import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { SHOW_BY_TALK_TEXT, SHOW_QUESTION, askShowCard, createShowByTalk, showCards } from './egdesk-show-by-talk.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { showTalkCards, showTalkEnabled, showTalkPlan, showTalkRequest, createShowByTalkController } from '../overlay/resources/EGDeskShowByTalk.sys.mjs'
import { revealRectPan } from '../overlay/resources/EGDeskSurfaceState.sys.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { talkRequestsNote, TALK_NOTE_SHOW, TALK_NOTE_HEAD, TALK_NOTE_TAIL } from './egdesk-talk-note.mjs'

// Flag EGDESK_SHOW_BY_TALK. Fake decision client, no real model; made-up cards.
const CARDS = [
  { id: 'egd-chat-card-3', kind: 'chat', focused: false, self: true, title: '주간 회의 메모' },
  { id: 'egd-card-7', kind: 'browser', focused: true, self: false, title: '배송 조회' },
  { id: 'egd-memo-2', kind: 'memo', focused: false, self: false, title: '출고 순서' },
]
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (answer, calls = []) => ({ decide: async req => { calls.push(req); return { answers: { show_card_pick: choice(...(Array.isArray(answer) ? answer : [answer])) } } } })
const ask = (over = {}) => askShowCard({ message: '메모 카드 보여줘', cards: CARDS, client: fake('card_3'), ...over })

test('question shape: one question, cards as numbers with kind and focus only, never a name or id', async () => {
  const calls = []
  const r = await ask({ client: fake('card_3', calls) })
  assert.deepEqual([r.status, r.cardId], ['show', 'egd-memo-2'])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].questions.map(q => q.name), ['show_card_pick'])
  assert.deepEqual(calls[0].questions[0].choices.map(c => c.value), ['card_1', 'card_2', 'card_3', 'none'])
  assert.equal(calls[0].input, "Cards:\n1. kind: chat; this conversation's own chat card; not focused\n2. kind: browser; another card; focused now\n3. kind: memo; another card; not focused\n\nMessage:\n메모 카드 보여줘")
  const sent = JSON.stringify(calls[0])
  for (const hidden of ['주간 회의 메모', '배송 조회', '출고 순서', 'egd-chat-card-3', 'egd-card-7', 'egd-memo-2']) assert.equal(sent.includes(hidden), false, `${hidden} stays on the device`)
  assert.deepEqual(showCards([{ id: 'a', kind: 'x', title: 'secret' }]), [{ id: 'a', kind: 'card', focused: false, self: false }]) // no name is even kept
})

test('show / none / unsure / unlisted / failed: only a sure, listed pick shows', async () => {
  assert.equal((await ask({ client: fake('card_2') })).cardId, 'egd-card-7')
  for (const answer of ['none', 'card_9']) { const r = await ask({ client: fake(answer) }); assert.equal(r.status, 'none', answer); assert.equal(r.cardId, undefined) }
  const unsure = await ask({ client: fake(['card_3', 0.5]) })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.cardId, undefined)
  assert.equal((await ask({ client: { decide: async () => { throw new Error('down') } } })).status, 'fallback')
  assert.equal((await ask({ client: null })).status, 'fallback')
  const calls = []
  assert.equal((await ask({ cards: [], client: fake('card_1', calls) })).status, 'none'); assert.equal(calls.length, 0) // nothing on the Desk: nothing is asked
  assert.equal((await ask({ message: '  ', client: fake('card_1', calls) })).status, 'none'); assert.equal(calls.length, 0)
})

test('once per turn; off answers nothing and asks nothing; no receipt sentence exists', async () => {
  const calls = []
  const body = { message: '메모 카드 보여줘', clientThreadId: 'room-1', cards: CARDS, turn: { runId: 'run-1', answerId: 'a-1' } }
  const off = createShowByTalk({ enabled: () => false, client: fake('card_3', calls) })
  assert.deepEqual(await off.intent(body), { status: 'none', reason: 'off' }); assert.equal(calls.length, 0)
  const on = createShowByTalk({ enabled: () => true, client: fake('card_3', calls) })
  assert.deepEqual(await on.intent(body), { status: 'show', cardId: 'egd-memo-2', apply: true })
  assert.deepEqual(await on.intent(body), { status: 'show', cardId: 'egd-memo-2', apply: false }) // a repeat is never applied again
  assert.equal(calls.length, 1)
  assert.equal((await on.intent({ ...body, turn: { runId: 'run-2' }, clientThreadId: '' })).status, 'none')
  const none = createShowByTalk({ enabled: () => true, client: fake('none', calls) })
  assert.deepEqual(await none.intent({ ...body, turn: { runId: 'run-3' } }), { status: 'none' })
  assert.equal(SHOW_BY_TALK_TEXT.receipt, null) // 승인 대기: a findable record is not shown by default
})

test('screen rules: capability, request (names never), camera plan by the surface helper; already on screen: no pan; zoom never changes', () => {
  assert.equal(showTalkEnabled({ capabilities: { showByTalk: true } }), true)
  assert.equal(showTalkEnabled({ capabilities: {} }), false)
  const cards = showTalkCards({ views: [{ id: 'a', kind: 'memo', title: 'X' }, { id: 'b', kind: 'browser' }, { id: 'a' }], focusedId: 'b', selfId: null })
  assert.deepEqual(cards, [{ id: 'a', kind: 'memo', focused: false, self: false }, { id: 'b', kind: 'browser', focused: true, self: false }])
  const run = { status: 'completed', runId: 'r1', answerId: 'an1', conversationId: 'c1' }
  const thread = { messages: [{ role: 'user', text: '메모 카드 보여줘' }] }
  assert.deepEqual(showTalkRequest({ run, thread, dm: true, clientThreadId: 'room', cards }), { message: '메모 카드 보여줘', clientThreadId: 'room', cards, turn: { conversationId: 'c1', runId: 'r1', answerId: 'an1' } })
  assert.equal(showTalkRequest({ run: { ...run, status: 'running' }, thread, dm: true, clientThreadId: 'room', cards }), null)
  assert.equal(showTalkRequest({ run, thread, dm: false, clientThreadId: 'room', cards }), null)
  assert.equal(showTalkRequest({ run, thread, dm: true, clientThreadId: 'room', cards: [] }), null)
  const safe = { left: 0, top: 0, right: 1000, bottom: 700 }
  const inside = showTalkPlan({ rect: { x: 100, y: 100, width: 200, height: 100 }, safe, pan: { x: 0, y: 0 }, zoom: 1, revealRectPan })
  assert.deepEqual(inside, { pan: { x: 0, y: 0 }, moved: false })
  const outside = showTalkPlan({ rect: { x: 1200, y: 100, width: 200, height: 100 }, safe, pan: { x: 0, y: 0 }, zoom: 1, revealRectPan })
  assert.deepEqual(outside, { pan: { x: -400, y: 0 }, moved: true }) // the smallest pan: its far edge meets the screen edge
  assert.equal(Object.keys(outside).includes('zoom'), false)
  const tooBig = showTalkPlan({ rect: { x: 1200, y: 100, width: 1400, height: 100 }, safe, pan: { x: 0, y: 0 }, zoom: 1, revealRectPan })
  assert.deepEqual(tooBig.pan, { x: -1200, y: 0 }) // cannot fit at this zoom: the surface's own rule (near edge), zoom unchanged
})

test('screen controller: asks once a turn seen running is finished; apply only for a fresh show; a failure shows nothing', async () => {
  const applied = []
  const posts = []
  const doFetch = async (url, init) => {
    if (String(url).startsWith('chrome://')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    posts.push([url, init.body]); return { ok: true, json: async () => ({ status: 'show', cardId: 'egd-memo-2', apply: true }) }
  }
  const c = createShowByTalkController({ fetch: doFetch, apply: r => applied.push(r) })
  assert.equal(c.due('k'), false) // not seen running
  await c.ensure('k', { message: 'm' }); assert.equal(posts.length, 0)
  c.watch('k'); assert.equal(c.due('k'), true)
  await c.ensure('k', { message: 'm' }); await c.ensure('k', { message: 'm' })
  assert.equal(posts.length, 1); assert.match(posts[0][0], /\/ontology\/show-card-intent$/)
  assert.deepEqual(applied, [{ cardId: 'egd-memo-2' }])
  const bad = createShowByTalkController({ fetch: async () => { throw new Error('x') }, apply: r => applied.push(r) })
  bad.watch('z'); await bad.ensure('z', { message: 'm' }); assert.equal(applied.length, 1)
})

test('route: absent without the flag (unknown route); present with it; the engine note and the egress register it', async () => {
  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const request = payload => Object.assign(Readable.from([Buffer.from(JSON.stringify(payload))]), { method: 'POST', url: '/ontology/show-card-intent', headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token } })
  const url = new URL('http://127.0.0.1:39218/ontology/show-card-intent')
  const body = { message: '메모 카드 보여줘', clientThreadId: 'room-9', cards: CARDS, turn: { runId: 'run-9' } }
  const sent = []
  await handleOntologyHttp(request(body), url, { binding, store: null, send: (s, data) => sent.push([s, data.code]) })
  const live = []
  await handleOntologyHttp(request(body), url, { binding, store: null, showTalk: createShowByTalk({ enabled: () => true, client: fake('card_3') }), send: (s, data) => live.push([s, data.status, data.cardId, data.apply]) })
  assert.deepEqual(sent, [[404, 'ONTOLOGY_ROUTE_NOT_FOUND']])
  assert.deepEqual(live, [[200, 'show', 'egd-memo-2', true]])
  assert.equal(talkRequestsNote({ env: {} }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SHOW, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'on' }, boardRoom: true }), null) // the screen asks only in a DM
  assert.ok(Array.isArray(EGRESS_SITES['egdesk-show-by-talk.mjs']))
  assert.match(EGRESS_SITES['egdesk-show-by-talk.mjs'].join(' '), /never a card name/)
})

test('off identity: the engine note and the other helpers outside this lane are the base text; added lines are clean', t => {
  let base = null
  try { base = execGitSyncCached(['show', 'bd306cdd:apps/firefox-ui-demo/helper/egdesk-talk-note.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { /* no history in this copy */ }
  if (!base) return t.skip('base commit not in this checkout')
  const now = readFileSync(new URL('./egdesk-talk-note.mjs', import.meta.url), 'utf8')
  const removed = base.split('\n').filter(line => !now.split('\n').includes(line)).filter(line => line !== 'export function talkRequestsNote({ env = process.env, boardRoom = false } = {}) {') // round o (fixready): the signature gains `usable`
  assert.deepEqual(removed, []) // only additions: with the flag off the block is the base block
  for (const file of ['egdesk-show-by-talk.mjs', '../overlay/resources/EGDeskShowByTalk.sys.mjs']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|io|cloud)/)
  }
})

test('Z-TALK-REL-B: foreground 4s timeout, aborted/non-function client guards, card_ambiguous block, prompt bounds, and fallback retry', async () => {
  const calls = []
  const body = { message: '메모 카드 보여줘', clientThreadId: 'room-rel', cards: CARDS, turn: { runId: 'run-timeout' } }
  const talk = createShowByTalk({ enabled: () => true, client: fake('card_3', calls) })
  assert.deepEqual(await talk.intent(body), { status: 'show', cardId: 'egd-memo-2', apply: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].timeoutMs, FOREGROUND_DECISION_TIMEOUT_MS)

  // Non-function client.decide returns not_configured without throwing
  assert.deepEqual(await ask({ client: {} }), { status: 'fallback', reason: 'not_configured' })
  assert.deepEqual(await ask({ client: { decide: 'bad' } }), { status: 'fallback', reason: 'not_configured' })

  // Pre-aborted signal returns aborted without invoking client.decide
  const preAbort = new AbortController()
  preAbort.abort()
  const abortCalls = []
  assert.deepEqual(await ask({ client: fake('card_3', abortCalls), signal: preAbort.signal }), { status: 'fallback', reason: 'aborted' })
  assert.equal(abortCalls.length, 0)

  // Signal aborted mid-call maps catch to aborted instead of unreachable
  const midAbort = new AbortController()
  const midClient = { decide: async () => { midAbort.abort(); throw new Error('aborted') } }
  assert.deepEqual(await ask({ client: midClient, signal: midAbort.signal }), { status: 'fallback', reason: 'aborted' })

  // Identical (kind, self, focused) descriptor blocks positional-bias selection
  const dupCards = [
    { id: 'c-chat', kind: 'chat', focused: false, self: true },
    { id: 'c-b1', kind: 'browser', focused: false, self: false },
    { id: 'c-b2', kind: 'browser', focused: false, self: false },
  ]
  const ambig = await ask({ cards: dupCards, client: fake('card_2') })
  assert.equal(ambig.status, 'none')
  assert.equal(ambig.reason, 'card_ambiguous')
  assert.equal(ambig.cardId, undefined)
  assert.equal(ambig.receipt?.useCase, 'chat.show_card')

  // Same kind with distinct focus state remains unambiguous
  const focusedDiff = [
    { id: 'c-b1', kind: 'browser', focused: true, self: false },
    { id: 'c-b2', kind: 'browser', focused: false, self: false },
  ]
  const clear = await ask({ cards: focusedDiff, client: fake('card_1') })
  assert.equal(clear.status, 'show')
  assert.equal(clear.cardId, 'c-b1')

  // Prompt explicitly covers ambiguous unfocused same-kind cards, pure negations, and quoted examples
  assert.match(SHOW_QUESTION, /multiple unfocused cards have the same kind/i)
  assert.match(SHOW_QUESTION, /pure negations/i)
  assert.match(SHOW_QUESTION, /quoted/i)
  const noneChoice = calls[0].questions[0].choices.find(c => c.value === 'none')
  assert.match(noneChoice.description, /multiple unfocused cards of the same kind/i)
  assert.match(noneChoice.description, /pure negations/i)

  // Transient fallback and uncertain clear seen so the turn can retry; accepted none stays cached
  let attempt = 0
  const flaky = {
    decide: async () => {
      attempt += 1
      if (attempt === 1) throw new Error('timeout')
      if (attempt === 2) return { answers: { show_card_pick: choice('card_3', 0.5) } }
      return { answers: { show_card_pick: choice('card_3', 0.95) } }
    },
  }
  const retrying = createShowByTalk({ enabled: () => true, client: flaky })
  const retryBody = { ...body, turn: { runId: 'run-retry' } }
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' })
  assert.deepEqual(await retrying.intent(retryBody), { status: 'none' })
  assert.deepEqual(await retrying.intent(retryBody), { status: 'show', cardId: 'egd-memo-2', apply: true })
  assert.equal(attempt, 3)

  const noneCalls = []
  const cachedNone = createShowByTalk({ enabled: () => true, client: fake('none', noneCalls) })
  const noneBody = { ...body, turn: { runId: 'run-none-cache' } }
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none' })
  assert.deepEqual(await cachedNone.intent(noneBody), { status: 'none', apply: false })
  assert.equal(noneCalls.length, 1)
})
