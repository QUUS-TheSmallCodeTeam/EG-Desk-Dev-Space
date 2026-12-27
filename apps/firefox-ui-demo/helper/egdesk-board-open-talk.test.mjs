import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { BOARD_OPEN_TALK_TEXT, OPEN_QUESTION, askBoardOpen, backable, createBoardOpenTalk, openCandidates } from './egdesk-board-open-talk.mjs'
import { boardOpenEnabled, boardOpenFacts, boardOpenRequest, createBoardOpenTalkController } from '../overlay/resources/EGDeskBoardOpenTalk.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { talkRequestsNote, TALK_NOTE_OPEN, TALK_NOTE_HEAD, TALK_NOTE_TAIL } from './egdesk-talk-note.mjs'

// Flag EGDESK_BOARD_OPEN_BY_TALK. Fake decision client, no real model; made-up Boards.
const BOARDS = [{ id: 'b-logi', title: '물류 Board' }, { id: 'b-ship', title: '배송 Board' }, { id: 'b-memo', title: '회의' }]
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (answer, calls = []) => ({ decide: async req => { calls.push(req); return { answers: { board_open_pick: choice(...(Array.isArray(answer) ? answer : [answer])) } } } })
const ask = (over = {}) => askBoardOpen({ message: '물류 Board 열어줘', boards: BOARDS, currentBoardId: 'b-memo', client: fake('open_1'), ...over })

test('question shape: one question, Boards by number with names, the one in view; options open_N / none (back only when allowed)', async () => {
  const calls = []
  const r = await ask({ client: fake('open_1', calls) })
  assert.deepEqual([r.status, r.boardId, r.prevBoardId], ['open', 'b-logi', 'b-memo'])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['board_open_pick'])
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['open_1', 'open_2', 'open_3', 'none'])
  assert.equal(calls[0].input, 'Boards:\n1. 물류 Board\n2. 배송 Board\n3. 회의\n\nIn view now: 3. 회의\n\nMessage:\n물류 Board 열어줘')
  const sent = JSON.stringify(calls[0])
  for (const hidden of ['b-logi', 'b-ship', 'b-memo']) assert.equal(sent.includes(hidden), false, `${hidden} (an id) stays on the device`)
  const withBack = []
  const last = { boardId: 'b-logi', prevBoardId: 'b-memo', turnsSince: 1 }
  await ask({ currentBoardId: 'b-logi', last, client: fake('back', withBack), message: '방금 Board로 돌아가줘' })
  assert.deepEqual(withBack[0].questions[0].choices.map(c => c.value), ['open_1', 'open_2', 'open_3', 'back', 'none'])
  assert.match(withBack[0].input, /In view now: 1\. 물류 Board\n\nBefore the last switch made by talk: 3\. 회의\n\nMessage:/)
})

test('open / none / unsure / unlisted / already in view / failed: only a sure, listed, other Board opens', async () => {
  assert.equal((await ask({ client: fake('open_2') })).boardId, 'b-ship')
  for (const answer of ['none', 'open_9', 'open_3', 'back']) { const r = await ask({ client: fake(answer) }); assert.equal(r.status, 'none', answer); assert.equal(r.boardId, undefined) } // open_3 is in view; back is not allowed
  const unsure = await ask({ client: fake(['open_1', 0.5]) })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.boardId, undefined)
  assert.equal((await ask({ client: { decide: async () => { throw new Error('down') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  const calls = []
  assert.equal((await ask({ boards: [], client: fake('open_1', calls) })).status, 'none'); assert.equal(calls.length, 0)
  assert.equal((await ask({ boards: [BOARDS[2]], client: fake('open_1', calls) })).status, 'none'); assert.equal(calls.length, 0) // only the Board in view: nothing to open
  assert.equal((await ask({ message: ' ', client: fake('open_1', calls) })).status, 'none'); assert.equal(calls.length, 0)
  assert.deepEqual(openCandidates([{ id: 'a', title: ' X ' }, { id: 'a', title: 'dup' }, { id: '', title: 'n' }, { id: 'c' }]), [{ id: 'a', title: 'X' }])
})

test('back: within 3 turns, only while the opened Board is still in view and the one before is still listed', async () => {
  const last = { boardId: 'b-logi', prevBoardId: 'b-memo', turnsSince: 1 }
  const r = await ask({ currentBoardId: 'b-logi', last, client: fake('back') })
  assert.deepEqual([r.status, r.boardId, r.prevBoardId], ['back', 'b-memo', 'b-logi'])
  assert.equal(backable({ last: { ...last, turnsSince: 3 }, currentBoardId: 'b-logi', boards: BOARDS }), true)
  assert.equal(backable({ last: { ...last, turnsSince: 4 }, currentBoardId: 'b-logi', boards: BOARDS }), false)
  assert.equal(backable({ last: { ...last, turnsSince: 0 }, currentBoardId: 'b-logi', boards: BOARDS }), false)
  assert.equal(backable({ last, currentBoardId: 'b-ship', boards: BOARDS }), false, 'the person moved by hand since')
  assert.equal(backable({ last, currentBoardId: 'b-logi', boards: [BOARDS[0]] }), false, 'the Board before is gone')
  assert.equal(backable({ last: { ...last, prevBoardId: null }, currentBoardId: 'b-logi', boards: BOARDS }), false, 'nothing was in view before')
  assert.equal((await ask({ currentBoardId: 'b-logi', last: { ...last, turnsSince: 4 }, client: fake('back') })).status, 'none')
})

test('once per turn; off answers nothing and asks nothing; back counts human turns in the room; no receipt sentence exists', async () => {
  const calls = []
  const body = (runId, extra = {}) => ({ message: 'x', clientThreadId: 'room-1', boards: BOARDS, currentBoardId: 'b-memo', turn: { runId }, ...extra })
  const off = createBoardOpenTalk({ enabled: () => false, client: fake('open_1', calls) })
  assert.deepEqual(await off.intent(body('r1')), { status: 'none', reason: 'off' }); assert.equal(calls.length, 0)
  const answers = []
  const client = { decide: async req => { calls.push(req); return { answers: { board_open_pick: choice(answers.shift()) } } } }
  const on = createBoardOpenTalk({ enabled: () => true, client })
  answers.push('open_1')
  assert.deepEqual(await on.intent(body('r1')), { status: 'open', boardId: 'b-logi', apply: true })
  assert.deepEqual(await on.intent(body('r1')), { status: 'open', boardId: 'b-logi', apply: false }) // a repeat is never applied again
  assert.equal(calls.length, 1)
  answers.push('none'); assert.deepEqual(await on.intent(body('r2', { currentBoardId: 'b-logi' })), { status: 'none' })
  answers.push('back'); assert.deepEqual(await on.intent(body('r3', { currentBoardId: 'b-logi' })), { status: 'back', boardId: 'b-memo', apply: true }) // two turns later: still within 3
  answers.push('back'); assert.deepEqual(await on.intent(body('r4', { currentBoardId: 'b-memo' })), { status: 'none' }) // going back is not taken back, and the Board in view is not the opened one
  // too late: more than 3 human turns after the switch
  const late = createBoardOpenTalk({ enabled: () => true, client })
  answers.push('open_1'); await late.intent(body('a1'))
  for (const id of ['a2', 'a3', 'a4']) { answers.push('none'); await late.intent(body(id, { currentBoardId: 'b-logi' })) }
  const before = calls.length
  answers.push('back'); assert.deepEqual(await late.intent(body('a5', { currentBoardId: 'b-logi' })), { status: 'none' })
  assert.equal(calls.length, before + 1); assert.deepEqual(calls.at(-1).questions[0].choices.map(c => c.value).includes('back'), false)
  assert.equal((await on.intent({ ...body('r9'), clientThreadId: '' })).status, 'none')
  assert.equal(BOARD_OPEN_TALK_TEXT.receipt, null) // 승인 대기: a findable record is not shown by default
})

test('screen rules: capability, rail rows as facts (names only), request in a DM only, once-per-turn controller with the turn gate', async () => {
  assert.equal(boardOpenEnabled({ capabilities: { boardOpenByTalk: true } }), true)
  assert.equal(boardOpenEnabled({ capabilities: {} }), false)
  const rows = [{ id: 'b1', label: '물류 Board', current: false, depth: 0, tooltip: 'secret' }, { id: 'b2', label: '회의', current: true }, { id: 'b1', label: 'dup' }, { id: 'b3' }]
  const facts = boardOpenFacts(rows)
  assert.deepEqual(facts, { boards: [{ id: 'b1', title: '물류 Board' }, { id: 'b2', title: '회의' }], currentBoardId: 'b2' })
  const run = { status: 'completed', runId: 'r1', answerId: 'an1', conversationId: 'c1' }
  const thread = { messages: [{ role: 'user', text: '물류 Board 열어줘' }] }
  assert.deepEqual(boardOpenRequest({ run, thread, dm: true, clientThreadId: 'room', facts }), { message: '물류 Board 열어줘', clientThreadId: 'room', boards: facts.boards, currentBoardId: 'b2', turn: { conversationId: 'c1', runId: 'r1', answerId: 'an1' } })
  assert.equal(boardOpenRequest({ run: { ...run, status: 'running' }, thread, dm: true, clientThreadId: 'room', facts }), null)
  assert.equal(boardOpenRequest({ run, thread, dm: false, clientThreadId: 'room', facts }), null)
  assert.equal(boardOpenRequest({ run, thread, dm: true, clientThreadId: 'room', facts: { boards: [], currentBoardId: null } }), null)
  const applied = []
  const posts = []
  const doFetch = async (url, init) => {
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    posts.push([url, init.body]); return { ok: true, json: async () => ({ status: 'open', boardId: 'b1', apply: true }) }
  }
  const c = createBoardOpenTalkController({ fetch: doFetch, apply: r => applied.push(r) })
  assert.equal(c.due('k'), false) // not seen running
  await c.ensure('k', { message: 'm' }); assert.equal(posts.length, 0)
  c.watch('k'); assert.equal(c.due('k'), true)
  await c.ensure('k', { message: 'm' }); await c.ensure('k', { message: 'm' })
  assert.equal(posts.length, 1); assert.match(posts[0][0], /\/ontology\/board-open-intent$/)
  assert.deepEqual(applied, [{ boardId: 'b1' }])
  c.skip('z'); assert.equal(c.due('z'), false)
  const bad = createBoardOpenTalkController({ fetch: async () => { throw new Error('x') }, apply: r => applied.push(r) })
  bad.watch('z'); await bad.ensure('z', { message: 'm' }); assert.equal(applied.length, 1)
})

test('route: absent without the flag (unknown route); present with it; the engine note and the egress register it', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const request = payload => Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), { method: 'POST', url: '/ontology/board-open-intent', headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } })
  const url = new URL('http://127.0.0.1:39218/ontology/board-open-intent')
  const body = { message: '물류 Board 열어줘', clientThreadId: 'room-9', boards: BOARDS, currentBoardId: 'b-memo', turn: { runId: 'run-9' } }
  const sent = []
  await handleOntologyHttp(request(body), url, { binding, store: null, send: (s, data) => sent.push([s, data.code]) })
  const live = []
  await handleOntologyHttp(request(body), url, { binding, store: null, boardOpenTalk: createBoardOpenTalk({ enabled: () => true, client: fake('open_1') }), send: (s, data) => live.push([s, data.status, data.boardId, data.apply]) })
  assert.deepEqual(sent, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND']])
  assert.deepEqual(live, [[200, 'open', 'b-logi', true]])
  assert.equal(talkRequestsNote({ env: {} }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_OPEN_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_OPEN, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_OPEN_BY_TALK: 'on' }, boardRoom: true }), null) // the screen asks only in a DM
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_OPEN_BY_TALK: 'on' }, usable: false }), null) // decisions unusable: nothing is promised to the engine
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_OPEN_BY_TALK: '1' } }), null)
  assert.match(EGRESS_SITES['egdesk-board-open-talk.mjs'].join(' '), /never a card name/)
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /\.\.\.\(boardOpenTalk && decisionUsable\(\) \? \{ boardOpenByTalk: true \} : \{\}\),/, 'capability only while decisions are usable')
  assert.match(server, /enabled: \(\) => boardOpenOn\(\) && decisionUsable\(\)/)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_BOARD_OPEN_BY_TALK',/)
})

test('off identity: the engine note and the other helpers keep the base text; added lines are clean', t => {
  let base = null
  try { base = execGitSyncCached(['show', '38dd025c:apps/firefox-ui-demo/helper/egdesk-talk-note.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { /* no history in this copy */ }
  if (!base) return t.skip('base commit not in this checkout')
  // e5eb44002: the note is told whether the engine takes effort levels (Antigravity does not); that one parameter is put back to the base line
  const now = readFileSync(new URL('./egdesk-talk-note.mjs', import.meta.url), 'utf8').replace('usable = true, efforts = true }', 'usable = true }')
  assert.deepEqual(base.split('\n').filter(line => !now.split('\n').includes(line)), []) // only additions
  for (const file of ['egdesk-board-open-talk.mjs', '../overlay/resources/EGDeskBoardOpenTalk.sys.mjs']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|io|cloud)/)
  }
})

test('Z-TALK-REL-A: 4s timeout, abort/client guards, board_ambiguous (NFKC+lower), fallback/uncertain retry, prompt guards', async () => {
  // Non-function client.decide and signal?.aborted guards
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: null } }), { status: 'fallback', reason: 'not_configured' })
  const preAborted = new AbortController(); preAborted.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ client: fake('open_1', abortCalls), signal: preAborted.signal }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)
  const midAbort = new AbortController()
  assert.deepEqual(await ask({ client: { decide: async () => { midAbort.abort(); throw new Error('aborted') } }, signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // NFKC + lowercase duplicate board titles -> board_ambiguous
  const dupBoards = [{ id: 'b-1', title: '물류 Board' }, { id: 'b-2', title: '물류 board' }, { id: 'b-3', title: 'ＡＢ' }, { id: 'b-4', title: 'ab' }]
  const amb1 = await ask({ boards: dupBoards, currentBoardId: null, client: fake('open_1') })
  assert.equal(amb1.status, 'none'); assert.equal(amb1.reason, 'board_ambiguous'); assert.ok(amb1.receipt)
  const amb2 = await ask({ boards: dupBoards, currentBoardId: null, client: fake('open_3') })
  assert.equal(amb2.status, 'none'); assert.equal(amb2.reason, 'board_ambiguous'); assert.ok(amb2.receipt)

  // Default FOREGROUND_DECISION_TIMEOUT_MS + fallback/uncertain deletes seen to allow retry while none stays cached
  const calls = []
  const outcomes = [
    () => { throw new Error('timeout') },
    () => ({ answers: { board_open_pick: choice('open_1', 0.4) } }),
    () => ({ answers: { board_open_pick: choice('open_1', 0.95) } }),
    () => ({ answers: { board_open_pick: choice('none', 0.95) } }),
  ]
  const client = { decide: async req => { calls.push(req); return outcomes.shift()() } }
  const talk = createBoardOpenTalk({ enabled: () => true, client })
  const makeBody = runId => ({ message: '물류 Board 열어줘', clientThreadId: 'room-retry', boards: BOARDS, currentBoardId: 'b-memo', turn: { runId } })
  assert.deepEqual(await talk.intent(makeBody('r1')), { status: 'none' }) // fallback -> seen deleted
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)
  assert.deepEqual(await talk.intent(makeBody('r1')), { status: 'none' }) // uncertain -> seen deleted
  assert.deepEqual(await talk.intent(makeBody('r1')), { status: 'open', boardId: 'b-logi', apply: true }) // retry succeeds
  assert.equal(calls.length, 3)
  assert.deepEqual(await talk.intent(makeBody('r2')), { status: 'none' }) // none is cached
  assert.deepEqual(await talk.intent(makeBody('r2')), { status: 'none', apply: false })
  assert.equal(calls.length, 4)

  // Prompt covers pure/contrastive negation, quoting, and crosstalk
  assert.match(OPEN_QUESTION, /contrastive negation/i)
  assert.match(OPEN_QUESTION, /pure negations/i)
  assert.match(OPEN_QUESTION, /quoting/i)
  assert.match(OPEN_QUESTION, /undoing something else/i)
})
