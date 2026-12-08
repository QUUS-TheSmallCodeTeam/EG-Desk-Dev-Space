import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { MEMO_BY_TALK_TEXT, MEMO_QUESTION, askMemoByTalk, createMemoByTalk, memoUndoable } from './egdesk-memo-by-talk.mjs'
import { createMemoByTalkController, memoTalkAnswer, memoTalkBefore, memoTalkEnabled, memoTalkRequest, memoTalkTarget, memoTalkText } from '../overlay/resources/EGDeskMemoByTalk.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { talkRequestsNote, TALK_NOTE_MEMO, TALK_NOTE_HEAD, TALK_NOTE_TAIL, TALK_NOTE_SHOW } from './egdesk-talk-note.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Flag EGDESK_MEMO_BY_TALK. Fake decision client, no real model; made-up sentences.
const BASE = '38dd025c'
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (answer, calls = []) => ({ decide: async req => { calls.push(req); return { answers: { memo_by_talk_intent: choice(...(Array.isArray(answer) ? answer : [answer])) } } } })
const ask = (over = {}) => askMemoByTalk({ message: '방금 답 메모로 남겨줘', hasAnswer: true, hasBefore: false, memoId: 'memo-new-1', open: [], client: fake('answer'), ...over })

test('question shape: one question; the message and three yes/no facts only; words always offered, before only with an earlier answer, answer only with an answer to this message, undo only with a memo to take back', async () => {
  const calls = []
  const r = await ask({ client: fake('answer', calls) })
  assert.deepEqual([r.status, r.source, r.memoId, r.receiptText], ['create', 'answer', 'memo-new-1', '메모로 남겼습니다'])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['memo_by_talk_intent'])
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['words', 'answer', 'none'])
  assert.equal(calls[0].input, 'Facts:\n- An answer to the Message has been given: yes\n- An answer the assistant gave before the Message exists in this conversation: no\n- A memo kept by talk in the last 3 messages is still open: no\n\nMessage:\n방금 답 메모로 남겨줘')
  const sent = JSON.stringify(calls[0])
  for (const hidden of ['memo-new-1', 'egd-']) assert.equal(sent.includes(hidden), false, `${hidden} stays on the device`)
  const none = []
  await ask({ hasAnswer: false, client: fake('words', none) })
  assert.deepEqual(none[0].questions[0].choices.map(c => c.value), ['words', 'none'])
  const last = { action: 'create', memoId: 'memo-old', turnsSince: 1 }
  const both = []
  await ask({ last, open: ['memo-old'], client: fake('none', both) })
  assert.deepEqual(both[0].questions[0].choices.map(c => c.value), ['words', 'answer', 'undo', 'none'])
})

test('earlier answer vs the answer to this message: before is offered only with an earlier answer, answer only with this turn\'s answer; the screen keeps the text of the one chosen', async () => {
  const offered = async over => { const calls = []; await ask({ client: fake('none', calls), ...over }); return calls[0] }
  assert.deepEqual((await offered({ hasAnswer: true, hasBefore: true })).questions[0].choices.map(c => c.value), ['words', 'before', 'answer', 'none'])
  assert.deepEqual((await offered({ hasAnswer: false, hasBefore: true })).questions[0].choices.map(c => c.value), ['words', 'before', 'none'])
  assert.deepEqual((await offered({ hasAnswer: true, hasBefore: false })).questions[0].choices.map(c => c.value), ['words', 'answer', 'none'])
  assert.deepEqual((await offered({ hasAnswer: false, hasBefore: false })).questions[0].choices.map(c => c.value), ['words', 'none'])
  const call = await offered({ hasAnswer: true, hasBefore: true })
  assert.match(call.input, /An answer the assistant gave before the Message exists in this conversation: yes/)
  const before = await ask({ hasBefore: true, client: fake('before') })
  assert.deepEqual([before.status, before.source], ['create', 'before'])
  assert.equal((await ask({ hasBefore: false, client: fake('before') })).status, 'none', 'no earlier answer: nothing to keep')
  // the screen: the checklist answer came BEFORE the memo request; this turn's own short reply is the other one
  const thread = { messages: [
    { role: 'user', text: '배포 전에 뭐 확인해?' },
    { role: 'assistant', runId: 'r1', answerId: 'a1', text: '1. 빌드 확인\n2. 마이그레이션 확인\n3. 롤백 준비' },
    { role: 'user', text: '방금 답 메모로 남겨줘' },
    { role: 'assistant', runId: 'r2', answerId: 'a2', text: '네, 알겠어요.' },
  ] }
  const run = { status: 'completed', runId: 'r2', answerId: 'a2', conversationId: 'c1' }
  const req = memoTalkRequest({ run, thread, dm: true, clientThreadId: 'dm1', memoId: 'memo-new-1' })
  assert.equal(req.body.hasBefore, true); assert.equal(req.body.hasAnswer, true)
  assert.equal(memoTalkBefore({ thread }).text, '1. 빌드 확인\n2. 마이그레이션 확인\n3. 롤백 준비')
  assert.equal(memoTalkTarget({ status: 'create', source: 'before', memoId: 'm1' }, req.texts).text, '1. 빌드 확인\n2. 마이그레이션 확인\n3. 롤백 준비')
  assert.equal(memoTalkTarget({ status: 'create', source: 'answer', memoId: 'm1' }, req.texts).text, '네, 알겠어요.')
  const sent = JSON.stringify(req.body)
  for (const hidden of ['빌드', '롤백', '알겠어요']) assert.equal(sent.includes(hidden), false, 'no answer text travels')
  assert.equal(memoTalkBefore({ thread: { messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }] } }), null, 'an answer after the last message is not an earlier one')
  assert.equal(memoTalkBefore({ thread: { messages: [{ role: 'assistant', text: '  ' }, { role: 'user', text: 'a' }] } }), null)
  assert.equal(memoTalkBefore({}), null)
  const longThread = { messages: [{ role: 'assistant', text: '가'.repeat(2500) }, { role: 'user', text: 'x' }] }
  assert.equal(memoTalkBefore({ thread: longThread }).text.length, 2000, 'the 2000 cut stays')
  assert.equal(memoTalkTarget({ status: 'create', source: 'before', memoId: 'm1' }, { before: '' }), null)
  // one message: ask a question and keep its answer; no earlier answer, this turn's answer is the one
  const one = memoTalkRequest({ run, thread: { messages: [{ role: 'user', text: '이 질문에 답하고 그 답을 메모로 남겨줘' }, { role: 'assistant', runId: 'r2', answerId: 'a2', text: '답입니다' }] }, dm: true, clientThreadId: 'dm1', memoId: 'm' })
  assert.deepEqual([one.body.hasBefore, one.body.hasAnswer, one.texts.before, one.texts.answer], [false, true, '', '답입니다'])
  // the bridge passes the fact through
  const calls = []
  const talk = createMemoByTalk({ enabled: () => true, client: fake('before', calls), store: () => ({ listMemoTalk: () => [], recordMemoTalk: () => true }) })
  const out = await talk.intent({ message: 'm', clientThreadId: 'dm9', hasAnswer: true, hasBefore: true, memoId: 'memo-q', open: [], turn: { runId: 'rq' } })
  assert.deepEqual([out.status, out.source, out.apply], ['create', 'before', true])
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['words', 'before', 'answer', 'none'])
})

test('create from the person\'s words or from the answer; the memo text never travels (only which one)', async () => {
  const words = await ask({ message: '이거 메모해줘: 금요일까지 배포 체크', client: fake('words') })
  assert.deepEqual([words.status, words.source], ['create', 'words'])
  assert.equal(JSON.stringify(words).includes('금요일'), false)
  // the screen takes the text from its own conversation
  const thread = { messages: [{ role: 'user', text: '이거 메모해줘: 금요일까지 배포 체크' }, { role: 'assistant', runId: 'r1', answerId: 'a1', text: '배포 점검표입니다.' }] }
  const run = { status: 'completed', runId: 'r1', answerId: 'a1', conversationId: 'c1' }
  const req = memoTalkRequest({ run, thread, dm: true, clientThreadId: 'dm1', open: ['memo-x'], memoId: 'memo-new-1' })
  assert.deepEqual(req.body, { message: '이거 메모해줘: 금요일까지 배포 체크', clientThreadId: 'dm1', hasAnswer: true, hasBefore: false, memoId: 'memo-new-1', open: ['memo-x'], turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  assert.equal(JSON.stringify(req.body).includes('배포 점검표'), false, 'the answer text stays on the device')
  assert.deepEqual(memoTalkTarget({ status: 'create', source: 'words', memoId: 'm1' }, req.texts), { action: 'create', memoId: 'm1', text: '이거 메모해줘: 금요일까지 배포 체크' })
  assert.deepEqual(memoTalkTarget({ status: 'create', source: 'answer', memoId: 'm1' }, req.texts), { action: 'create', memoId: 'm1', text: '배포 점검표입니다.' })
  assert.equal(memoTalkTarget({ status: 'create', source: 'answer', memoId: 'm1' }, { words: 'x', answer: '' }), null) // no answer text: no memo
  assert.equal(memoTalkTarget({ status: 'create', source: 'other', memoId: 'm1' }, req.texts), null)
  assert.equal(memoTalkText('가'.repeat(2500)).length, 2000)
  assert.equal(memoTalkAnswer({ thread: { messages: [{ role: 'assistant', runId: 'r9', text: 'x' }] }, run }), null)
  // nothing to ask: unfinished turn, a Board Thread, an empty message
  assert.equal(memoTalkRequest({ run: { ...run, status: 'running' }, thread, dm: true, clientThreadId: 'dm1', memoId: 'm' }), null)
  assert.equal(memoTalkRequest({ run, thread, dm: false, clientThreadId: 'dm1', memoId: 'm' }), null)
  assert.equal(memoTalkRequest({ run, thread: { messages: [{ role: 'user', text: '  ' }] }, dm: true, clientThreadId: 'dm1', memoId: 'm' }), null)
  assert.equal(memoTalkEnabled({ capabilities: { memoByTalk: true } }), true); assert.equal(memoTalkEnabled({ capabilities: {} }), false)
})

test('unsure, none, unreadable, failed, an answer the facts do not allow: nothing is created, no receipt', async () => {
  for (const answer of ['none', ['words', 0.5], ['answer', 0.4], 'bogus']) {
    const r = await ask({ client: fake(answer) })
    assert.notEqual(r.status, 'create', JSON.stringify(answer)); assert.equal(r.receiptText, undefined); assert.equal(r.memoId, undefined)
  }
  assert.equal((await ask({ client: fake(['words', 0.5]) })).status, 'uncertain')
  assert.equal((await ask({ hasAnswer: false, client: fake('answer') })).status, 'none') // no answer to keep
  assert.equal((await ask({ client: fake('undo') })).status, 'none') // no memo to take back
  assert.equal((await ask({ client: { decide: async () => { throw new Error('x') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  assert.equal((await ask({ message: '  ' })).status, 'none')
  assert.equal((await ask({ memoId: '' })).status, 'none')
  assert.equal(memoUndoable({ last: { action: 'create', memoId: 'm', turnsSince: 4 }, open: ['m'] }), false)
  assert.equal(memoUndoable({ last: { action: 'undo', memoId: 'm', turnsSince: 1 }, open: ['m'] }), false)
  assert.equal(memoUndoable({ last: { action: 'create', memoId: 'm', turnsSince: 3 }, open: [] }), false) // the memo is not open any more
  assert.equal(memoUndoable({ last: { action: 'create', memoId: 'm', turnsSince: 3 }, open: ['m'] }), true)
})

function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-memo-by-talk-')
  const open = () => openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  let store = open()
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return { get store() { return store }, reopen() { store.close(); store = open(); return store } }
}
let n = 0
const say = (store, clientThreadId) => { n += 1; store.acceptRequest({ clientThreadId, requestId: `req-${n}`, fingerprint: `f-${n}`, ts: 10 + n, localMessageId: `msg-${n}`, message: { id: `msg-${n}`, text: 'fixture', role: 'user' } }) }
const body = (runId, over = {}) => ({ message: '방금 답 메모로 남겨줘', clientThreadId: 'dm1', hasAnswer: true, memoId: `memo-${runId}`, open: [], turn: { conversationId: 'c1', runId, answerId: `ans-${runId}` }, ...over })

test('store flow: create is recorded once (also after a bridge restart); undo within 3 turns removes it; a second undo, the 4th turn or a closed memo change nothing', async t => {
  const h = storeFor(t)
  h.store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  const calls = []
  const talk = answer => createMemoByTalk({ enabled: () => true, client: fake(answer, calls), store: () => h.store })
  say(h.store, 'dm1')
  const first = await talk('words').intent(body('r1'))
  assert.deepEqual(first, { status: 'create', memoId: 'memo-r1', receiptText: '메모로 남겼습니다', source: 'words', apply: true })
  assert.deepEqual(talk('none').receipts('dm1'), [{ runId: 'r1', answerId: 'ans-r1', action: 'create', memoId: 'memo-r1', text: '메모로 남겼습니다' }])
  assert.deepEqual(talk('none').receipts('dm2'), [])
  h.reopen() // bridge restart: the same turn asked again by the screen
  const asked = calls.length
  const again = await talk('answer').intent(body('r1', { memoId: 'memo-other' }))
  assert.deepEqual([again.apply, again.memoId, again.receiptText], [false, 'memo-r1', '메모로 남겼습니다']); assert.equal(calls.length, asked)
  for (const id of ['r2', 'r3']) { say(h.store, 'dm1'); assert.deepEqual(await talk('none').intent(body(id, { open: ['memo-r1'] })), { status: 'none' }) }
  say(h.store, 'dm1') // the 3rd human message after the memo
  const undo = await talk('undo').intent(body('r4', { open: ['memo-r1'] }))
  assert.deepEqual(undo, { status: 'undo', memoId: 'memo-r1', receiptText: '메모를 지웠습니다', apply: true })
  say(h.store, 'dm1')
  assert.equal((await talk('undo').intent(body('r5', { open: ['memo-r1'] }))).status, 'none') // an undo is not undone
  say(h.store, 'dm1'); assert.equal((await talk('words').intent(body('r6'))).status, 'create')
  say(h.store, 'dm1'); assert.equal((await talk('undo').intent(body('r7', { open: [] }))).status, 'none') // the person closed it by hand
  for (const id of ['r8', 'r9', 'r10']) { say(h.store, 'dm1'); await talk('none').intent(body(id, { open: ['memo-r6'] })) }
  say(h.store, 'dm1'); assert.equal((await talk('undo').intent(body('r11', { open: ['memo-r6'] }))).status, 'none') // 4th turn: too late
  assert.deepEqual(h.store.listMemoTalk('dm1').map(r => [r.action, r.memoId]), [['create', 'memo-r1'], ['undo', 'memo-r1'], ['create', 'memo-r6']])
  assert.equal(JSON.stringify(h.store.listMemoTalk('dm1')).includes('메모해줘'), false, 'no memo text is stored by the bridge')
})

test('turn gate: a turn is asked only when this window saw it running; one request per turn; a failure shows nothing; apply only for a fresh answer', async () => {
  const applied = []
  const posts = []
  let reply = { status: 'create', source: 'answer', memoId: 'memo-r1', receiptText: '메모로 남겼어요', apply: true }
  const doFetch = async (url, init) => {
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    posts.push([url, init.body]); return { ok: true, json: async () => reply }
  }
  const c = createMemoByTalkController({ fetch: doFetch, apply: r => { applied.push(r); return true } })
  const request = { body: { message: 'm', clientThreadId: 'dm1' }, texts: { words: 'W', answer: 'A' } }
  assert.equal(c.due('k'), false) // an old turn found finished (restart, reopened conversation) was never seen running
  await c.ensure('k', request); assert.equal(posts.length, 0)
  c.watch('k'); assert.equal(c.due('k'), true)
  await c.ensure('k', request); await c.ensure('k', request)
  assert.equal(posts.length, 1); assert.match(posts[0][0], /\/ontology\/memo-by-talk-intent$/)
  assert.deepEqual(applied, [{ action: 'create', memoId: 'memo-r1', text: 'A' }])
  assert.deepEqual(c.entry('k'), { status: 'receipt', text: '메모로 남겼어요', memoId: 'memo-r1', action: 'create', applied: true })
  reply = { status: 'create', source: 'words', memoId: 'memo-r1', receiptText: '메모로 남겼어요', apply: false } // a repeat: the line only
  c.watch('k2'); await c.ensure('k2', request); assert.equal(applied.length, 1); assert.equal(c.entry('k2').status, 'receipt')
  reply = { status: 'none' }; c.watch('k3'); await c.ensure('k3', request); assert.equal(c.entry('k3').status, 'none')
  const bad = createMemoByTalkController({ fetch: async () => { throw new Error('x') }, apply: r => applied.push(r) })
  bad.watch('z'); await bad.ensure('z', request); assert.equal(applied.length, 1); assert.equal(bad.entry('z').status, 'none')
  c.skip('s'); assert.equal(c.due('s'), false)
})

test('flag off: no request, no write, no receipt, no route; an unsaved record means no change', async t => {
  const h = storeFor(t); h.store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  const before = JSON.stringify(h.store.listEvents('dm1'))
  const calls = []
  const off = createMemoByTalk({ enabled: () => false, client: fake('words', calls), store: () => h.store })
  assert.deepEqual(await off.intent(body('r1')), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0); assert.deepEqual(off.receipts('dm1'), []); assert.deepEqual(h.store.listMemoTalk('dm1'), [])
  assert.equal(JSON.stringify(h.store.listEvents('dm1')), before)
  const on = createMemoByTalk({ enabled: () => true, client: fake('words', calls), store: () => h.store })
  assert.deepEqual(await on.intent(body('r1', { clientThreadId: 'never-made' })), { status: 'none', reason: 'not_stored' }) // the record could not be kept: nothing is applied
  const unsaved = createMemoByTalk({ enabled: () => true, client: fake('words', calls), store: () => ({ listMemoTalk: () => [], recordMemoTalk: () => null }) })
  assert.deepEqual(await unsaved.intent(body('r1b')), { status: 'none', reason: 'not_stored' })
  assert.deepEqual(await on.intent({ message: 'x' }), { status: 'none', reason: 'invalid_input' })
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const request = (payload, method = 'POST', path = '/ontology/memo-by-talk-intent') => Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), { method, url: path, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } })
  const url = new URL('http://127.0.0.1:39218/ontology/memo-by-talk-intent')
  const missing = []
  await handleOntologyHttp(request(body('r2')), url, { binding, store: null, send: (s, data) => missing.push([s, data.code]) })
  assert.deepEqual(missing, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND']])
  say(h.store, 'dm1')
  const live = []
  await handleOntologyHttp(request(body('r2')), url, { binding, store: null, memoTalk: createMemoByTalk({ enabled: () => true, client: fake('words'), store: () => h.store }), send: (s, data) => live.push([s, data.status, data.memoId, data.apply]) })
  assert.deepEqual(live, [[200, 'create', 'memo-r2', true]])
  const rcpt = []
  const receiptsUrl = new URL('http://127.0.0.1:39218/ontology/memo-by-talk-receipts?clientThreadId=dm1')
  await handleOntologyHttp(request({}, 'GET', '/ontology/memo-by-talk-receipts?clientThreadId=dm1'), receiptsUrl, { binding, store: null, memoTalk: createMemoByTalk({ enabled: () => true, client: fake('none'), store: () => h.store }), send: (s, data) => rcpt.push([s, data.receipts.map(r => r.memoId)]) })
  assert.deepEqual(rcpt, [[200, ['memo-r2']]])
})

test('registration: egress, engine note (no promise, no outcome), engine check list, capability only while decisions are usable, one constant of words', () => {
  assert.ok(Array.isArray(EGRESS_SITES['egdesk-memo-by-talk.mjs']))
  assert.match(EGRESS_SITES['egdesk-memo-by-talk.mjs'].join(' '), /never the answer\\'s text|never the answer's text/)
  assert.equal(talkRequestsNote({ env: {} }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMO_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_MEMO, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMO_BY_TALK: 'on' }, boardRoom: true }), null) // the screen asks only in a DM
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMO_BY_TALK: 'on' }, usable: false }), null) // decisions unusable: nothing is promised
  assert.equal(talkRequestsNote({ env: { EGDESK_MEMO_BY_TALK: 'on', EGDESK_SHOW_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SHOW, TALK_NOTE_MEMO, TALK_NOTE_TAIL].join('\n'))
  assert.doesNotMatch(TALK_NOTE_MEMO, /will|done|\u2014/)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_MEMO_BY_TALK', \/\/ round p/)
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.ok(bridge.includes('...(memoByTalk && decisionUsable() ? { memoByTalk: true } : {}),'), 'the capability is listed only while decisions are usable')
  assert.ok(bridge.includes("process.env.EGDESK_MEMO_BY_TALK === 'on'"))
  assert.deepEqual(Object.keys(MEMO_BY_TALK_TEXT), ['created', 'undone']) // 승인 대기: the only words of this flow
})

test('off identity: every base line of the touched helpers is still present; added lines are clean', t => {
  // After the merge the working tree also carries other lanes, so this lane's own commit is compared with the base (git show, never the working tree).
  const LANE = 'd883a8a6'
  const show = (commit, file) => { try { return execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${file}`], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
  const git = file => show(BASE, file)
  if (!git('helper/egdesk-talk-note.mjs')) return t.skip('base commit not in this checkout')
  if (!show(LANE, 'helper/egdesk-talk-note.mjs')) return t.skip('lane commit not in this checkout')
  for (const file of ['helper/egdesk-talk-note.mjs', 'helper/egdesk-chat-store.mjs', 'helper/egdesk-decision-egress.mjs', 'helper/egdesk-real-engine-check.mjs', 'helper/codex-bridge-server.mjs', 'helper/egdesk-ontology-http.mjs']) {
    const now = new Set(show(LANE, file).split('\n'))
    const lost = git(file).split('\n').filter(line => !now.has(line))
    // the ontology handler's signature and its wiring line gain the memoTalk parameter: the only rewritten base lines
    for (const line of lost) assert.ok(/^export (async )?function (handleOntologyHttp|createOntologyHttpHandler)\(|^  return \(req, res, url\) => handleOntologyHttp\(|^const handleOntologyHttp = createOntologyHttpHandler\(/.test(line), `${file}: base line changed: ${line.slice(0, 80)}`)
  }
  for (const file of ['helper/egdesk-memo-by-talk.mjs', 'overlay/resources/EGDeskMemoByTalk.sys.mjs']) {
    assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /\u2014|\/Users\/|@[a-z0-9-]+\.(com|io|cloud)/)
  }
})

test('Z-TALK-REL-A: 4s timeout, abort/client guards, empty answerId normalization, inserted:false, prompt guards', async t => {
  // Non-function client.decide and signal?.aborted guards
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: 'bad' } }), { status: 'fallback', reason: 'not_configured' })
  const preAborted = new AbortController(); preAborted.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ client: fake('words', abortCalls), signal: preAborted.signal }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)
  const midAbort = new AbortController()
  assert.deepEqual(await ask({ client: { decide: async () => { midAbort.abort(); throw new Error('aborted') } }, signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // Default FOREGROUND_DECISION_TIMEOUT_MS + empty answerId '' normalized to null in real openChatStore
  const h = storeFor(t)
  h.store.createConversation({ clientThreadId: 'dm-empty', title: 't', createdAt: 1 })
  say(h.store, 'dm-empty')
  const calls = []
  const talk = createMemoByTalk({ enabled: () => true, client: fake('words', calls), store: () => h.store })
  const saved = await talk.intent(body('r-empty', { clientThreadId: 'dm-empty', turn: { conversationId: 'c1', runId: 'r-empty', answerId: '' } }))
  assert.equal(saved.status, 'create'); assert.equal(saved.apply, true)
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)
  assert.equal(h.store.listMemoTalk('dm-empty')[0].answerId, null)

  // saved.inserted === false -> apply: false
  const dupTalk = createMemoByTalk({
    enabled: () => true,
    client: fake('words'),
    store: {
      listMemoTalk: () => [],
      recordMemoTalk: () => ({ runId: 'r-dup', action: 'create', memoId: 'memo-r-dup', text: MEMO_BY_TALK_TEXT.created, inserted: false }),
    },
  })
  const dup = await dupTalk.intent(body('r-dup'))
  assert.equal(dup.status, 'create'); assert.equal(dup.apply, false)

  // Prompt covers pure negation, quoting, and non-memo undo crosstalk
  assert.match(MEMO_QUESTION, /pure negations/i)
  assert.match(MEMO_QUESTION, /quoting/i)
  assert.match(MEMO_QUESTION, /undoing something else/i)
})
