import test from 'node:test'
import assert from 'node:assert/strict'
import { CHAT_SETTINGS_TALK_TEXT, askSettingsIntent, createSettingsTalk, stepEffort } from './egdesk-chat-settings-talk.mjs'
import { createSettingsTalkController, settingsTalkRequest } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

// Flag EGDESK_CHAT_SETTINGS_BY_TALK. Fake decision client, no real model; made-up sentences.
const LEVELS = ['low', 'medium', 'high']
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const fake = (value, calls = [], confidence) => ({ decide: async req => { calls.push(req); return { answers: { chat_settings_intent: choice(value, confidence) } } } })
const body = (over = {}) => ({ message: '좀 더 꼼꼼하게 봐줘', engine: 'codex', effort: 'medium', levels: LEVELS, turn: { conversationId: 'c1', runId: 'r1' }, ...over })

test('step: one level, edge stays', () => {
  assert.deepEqual(stepEffort({ levels: LEVELS, current: 'medium', direction: 'up' }), { effort: 'high', edge: false })
  assert.deepEqual(stepEffort({ levels: LEVELS, current: 'medium', direction: 'down' }), { effort: 'low', edge: false })
  assert.deepEqual(stepEffort({ levels: LEVELS, current: 'high', direction: 'up' }), { effort: 'high', edge: true })
  assert.deepEqual(stepEffort({ levels: LEVELS, current: 'nope', direction: 'up' }), { effort: null, edge: false })
})

test('1: more careful intent raises one step with a receipt; the request holds only message and current settings', async () => {
  const calls = []
  const r = await askSettingsIntent({ ...body(), client: fake('more_careful', calls) })
  assert.equal(r.status, 'raise'); assert.equal(r.effort, 'high'); assert.equal(r.receiptText, CHAT_SETTINGS_TALK_TEXT.more)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].questions[0].name, 'chat_settings_intent')
  assert.equal(calls[0].input, 'Current Settings:\n- Engine: codex\n- Effort: medium\n- Offered efforts (low to high): low, medium, high\n\nMessage:\n좀 더 꼼꼼하게 봐줘')
  const f = await askSettingsIntent({ ...body({ message: '빠르게 해줘' }), client: fake('faster') })
  assert.equal(f.status, 'lower'); assert.equal(f.effort, 'low'); assert.equal(f.receiptText, CHAT_SETTINGS_TALK_TEXT.faster)
})

test('2: not a settings message, an unsure or failed answer: no change, no receipt', async () => {
  const none = await askSettingsIntent({ ...body(), client: fake('none') })
  assert.equal(none.status, 'none'); assert.equal(none.receiptText, undefined)
  const unsure = await askSettingsIntent({ ...body(), client: fake('more_careful', [], 0.5) })
  assert.equal(unsure.status, 'uncertain'); assert.equal(unsure.effort, undefined)
  const down = await askSettingsIntent({ ...body(), client: { decide: async () => { throw new Error('x') } } })
  assert.equal(down.status, 'fallback')
})

test('3: end of the range stays and says nothing', async () => {
  const top = await askSettingsIntent({ ...body({ effort: 'high' }), client: fake('more_careful') })
  assert.equal(top.status, 'none'); assert.equal(top.edge, true); assert.equal(top.receiptText, undefined)
  const bottom = await askSettingsIntent({ ...body({ effort: 'low' }), client: fake('faster') })
  assert.equal(bottom.status, 'none'); assert.equal(bottom.receiptText, undefined)
})

test('4: flag off: no request at all', async () => {
  const calls = []
  const talk = createSettingsTalk({ enabled: () => false, client: fake('more_careful', calls) })
  assert.deepEqual(await talk.intent(body()), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0)
})

test('5: once per turn; a repeat is not applied; another conversation is asked on its own', async () => {
  const calls = []
  const talk = createSettingsTalk({ enabled: () => true, client: fake('more_careful', calls) })
  const a = await talk.intent(body())
  assert.equal(a.apply, true); assert.equal(a.effort, 'high')
  const again = await talk.intent(body())
  assert.equal(again.apply, false); assert.equal(calls.length, 1)
  const other = await talk.intent(body({ effort: 'low', turn: { conversationId: 'c2', runId: 'r1' } }))
  assert.equal(other.effort, 'medium'); assert.equal(calls.length, 2)
})

test('screen controller: applies a fresh change only to its own conversation setter, shows the receipt; flag off writes nothing', async () => {
  const applied = []
  const answers = [{ status: 'raise', effort: 'high', receiptText: CHAT_SETTINGS_TALK_TEXT.more, apply: true }, { status: 'none' }, { status: 'raise', effort: 'high', receiptText: CHAT_SETTINGS_TALK_TEXT.more, apply: false }]
  const fetched = []
  const doFetch = async (url, init) => { fetched.push(url)
    if (String(url).includes('binding.json')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    return { ok: true, json: async () => answers.shift() } }
  const c1 = createSettingsTalkController({ fetch: doFetch, apply: e => applied.push(['c1', e]) })
  await c1.ensure('c1/r1', { message: 'm' }); await c1.ensure('c1/r1', { message: 'm' })
  assert.deepEqual(applied, [['c1', 'high']]); assert.equal(c1.entry('c1/r1').text, CHAT_SETTINGS_TALK_TEXT.more)
  await c1.ensure('c1/r2', { message: 'm' }); assert.equal(c1.entry('c1/r2').status, 'none')
  const c2 = createSettingsTalkController({ fetch: doFetch, apply: e => applied.push(['c2', e]) })
  await c2.ensure('c2/r1', { message: 'm' }); assert.deepEqual(applied, [['c1', 'high']]); assert.equal(c2.entry('c2/r1').text, CHAT_SETTINGS_TALK_TEXT.more)
  assert.equal(settingsTalkRequest({ run: { status: 'running', conversationId: 'c', runId: 'r' }, messages: [{ role: 'user', text: 'x' }], engine: 'codex', effort: 'low', levels: LEVELS }), null)
  assert.deepEqual(settingsTalkRequest({ run: { status: 'completed', conversationId: 'c', runId: 'r' }, messages: [{ role: 'user', text: ' x ' }], engine: 'codex', effort: 'low', levels: LEVELS }),
    { message: 'x', engine: 'codex', effort: 'low', levels: LEVELS, turn: { conversationId: 'c', runId: 'r' } })
})

// Round m (settings receipt): persisted receipt, restart-proof once-per-turn, the effort goes to the conversation of the turn.
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { rmSync } from 'node:fs'
function storeFor(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-settings-receipt-')
  const open = () => openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  let store = open()
  t.after(() => { try { store.close() } catch { /* closed */ } rmSync(dataDir, { recursive: true, force: true }) })
  return { get store() { return store }, reopen() { store.close(); store = open(); return store } }
}
function bindNative(store, clientThreadId, conversationId) {
  store.createConversation({ clientThreadId, title: 't', createdAt: 1 })
  store.bindNative({ clientThreadId, conversationId })
}
const bodyA = (over = {}) => body({ turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' }, ...over })

test('settings receipt: stored by answerId, same after restart, repeat after bridge restart does not change twice, other conversation separate', async t => {
  const h = storeFor(t)
  bindNative(h.store, 'th1', 'c1'); bindNative(h.store, 'th2', 'c2')
  const calls = []
  const talk = () => createSettingsTalk({ enabled: () => true, client: fake('more_careful', calls), store: () => h.store })
  const first = await talk().intent(bodyA())
  assert.equal(first.status, 'raise'); assert.equal(first.apply, true)
  const read = store => listSettingsReceiptsOf(store, 'c1')
  assert.deepEqual(read(h.store), [{ runId: 'r1', answerId: 'a1', effort: 'high', text: CHAT_SETTINGS_TALK_TEXT.more }]) // (1)
  assert.deepEqual(read(h.reopen()), [{ runId: 'r1', answerId: 'a1', effort: 'high', text: CHAT_SETTINGS_TALK_TEXT.more }]) // (2)
  assert.deepEqual(read(h.store).length, 1); assert.deepEqual(listSettingsReceiptsOf(h.store, 'c2'), []) // (4)
  const again = await talk().intent(bodyA()) // (5) new bridge (empty memory), same turn
  assert.equal(again.apply, false); assert.equal(again.receiptText, CHAT_SETTINGS_TALK_TEXT.more); assert.equal(calls.length, 1)
  assert.equal(read(h.store).length, 1)
  const other = await talk().intent(bodyA({ turn: { conversationId: 'c2', runId: 'r1', answerId: 'a9' } }))
  assert.equal(other.apply, true); assert.equal(listSettingsReceiptsOf(h.store, 'c2').length, 1)
  const faster = await talk().receipts('c1'); assert.equal(faster.length, 1)
})

test('settings receipt: flag off asks nothing, writes nothing, lists nothing', async t => {
  const h = storeFor(t); bindNative(h.store, 'th1', 'c1')
  const calls = []
  const off = createSettingsTalk({ enabled: () => false, client: fake('more_careful', calls), store: () => h.store })
  assert.deepEqual(await off.intent(bodyA()), { status: 'none', reason: 'off' })
  assert.equal(calls.length, 0); assert.deepEqual(off.receipts('c1'), []); assert.deepEqual(listSettingsReceiptsOf(h.store, 'c1'), []) // (3)
})

test('screen controller: effort goes to the conversation of the turn, not the one that created the controller', async () => {
  const applied = []
  const doFetch = async url => (String(url).includes('binding.json')
    ? { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) }
    : { ok: true, json: async () => ({ status: 'raise', effort: 'high', receiptText: CHAT_SETTINGS_TALK_TEXT.more, apply: true }) })
  const c = createSettingsTalkController({ fetch: doFetch, apply: (e, id) => applied.push([id, e]) })
  const run = (conv, runId) => ({ status: 'completed', conversationId: conv, runId, answerId: `ans-${runId}` })
  const req = r => settingsTalkRequest({ run: r, messages: [{ role: 'user', text: 'x' }], engine: 'codex', effort: 'medium', levels: LEVELS })
  await c.ensure('A/1', req(run('A', '1')), 'threadA'); await c.ensure('B/1', req(run('B', '1')), 'threadB')
  assert.deepEqual(applied, [['threadA', 'high'], ['threadB', 'high']])
})
function listSettingsReceiptsOf(store, id) { return store.listSettingsTalk(id) }
