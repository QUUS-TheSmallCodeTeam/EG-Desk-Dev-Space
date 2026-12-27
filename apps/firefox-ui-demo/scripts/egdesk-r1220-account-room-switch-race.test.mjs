import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const SLOT_B = 'codex-slot-b00001'
const SLOT_C = 'codex-slot-c00002'

const makeRoom = (overrides = {}) => ({
  id: 'room-a',
  type: 'dm',
  title: 'Synthetic Room',
  engineId: 'codex',
  engineProfileId: 'codex-default',
  conversationId: 'conv-1',
  clientBindingId: 'binding-1',
  bindingAccountKey: 'codex:chatgpt:a\x40example.test',
  bindingState: 'verified',
  retainedNativeBinding: null,
  messages: [{ id: 'm1', role: 'user', content: 'hello', status: 'complete' }],
  ...overrides,
})

function extractSwitchHarness({ fetchImpl }) {
  const body = surface.match(/      async switchRoomAccount\(threadId, engineProfileId\) \{\n([\s\S]*?)\n      \},\n      forkAvailability/)?.[1]
  assert.ok(body, 'switchRoomAccount method must exist')
  const state = { codex: { threads: [makeRoom()], threadDrafts: { 'room-a': 'draft text' } } }
  const emits = []
  const run = new Function(
    'threadId', 'engineProfileId', 'readSurfacePref', 'getCodexThreadById',
    'state', 'threadBusy', 'fetchJson', 'ChatState', 'updateThreadById', 'emit',
    `return (async () => {${body}\n})();`,
  )
  const call = (threadId, slot) => run(
    threadId, slot,
    () => 'on',
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    state,
    () => false,
    fetchImpl,
    ChatState,
    (id, fn) => { state.codex.threads = state.codex.threads.map(t => (t.id === id ? fn(t) : t)) },
    () => emits.push(1),
  )
  return { call, state, emits }
}

test('out-of-order switchRoomAccount responses do not overwrite the newer account slot with an older response', async () => {
  const resolvers = []
  const h = extractSwitchHarness({
    fetchImpl: (_path, init) => new Promise(resolve => {
      resolvers.push({ body: JSON.parse(init.body), resolve })
    }),
  })
  const first = h.call('room-a', SLOT_B)
  const second = h.call('room-a', SLOT_C)
  assert.equal(resolvers.length, 2)

  // Second request finishes first -> switches local room to SLOT_C.
  resolvers[1].resolve({ status: 'switched', clientThreadId: 'binding-1', engineProfileId: SLOT_C })
  assert.deepEqual(await second, { status: 'switched' })
  assert.equal(h.state.codex.threads[0].engineProfileId, SLOT_C)

  // First request finishes later -> must NOT overwrite SLOT_C back to SLOT_B.
  resolvers[0].resolve({ status: 'switched', clientThreadId: 'binding-1', engineProfileId: SLOT_B })
  await first
  assert.equal(
    h.state.codex.threads[0].engineProfileId,
    SLOT_C,
    'stale response from earlier switch must not clobber newer engineProfileId',
  )
})

test('retry returning unchanged reconciles stale local room state when prior response was lost', async () => {
  let attempt = 0
  const h = extractSwitchHarness({
    fetchImpl: async () => {
      attempt += 1
      if (attempt === 1) throw Object.assign(new Error('network drop'), { code: 'NETWORK_ERROR' })
      return { status: 'unchanged', clientThreadId: 'binding-1', engineProfileId: SLOT_B }
    },
  })
  // First attempt: server switched, but client lost response -> client still has codex-default + conv-1.
  const r1 = await h.call('room-a', SLOT_B)
  assert.equal(r1.status, 'refused')
  assert.equal(h.state.codex.threads[0].engineProfileId, 'codex-default')
  assert.equal(h.state.codex.threads[0].conversationId, 'conv-1')

  // Retry with same slot -> server returns unchanged -> client must reconcile to SLOT_B and clear stale conv-1.
  const r2 = await h.call('room-a', SLOT_B)
  assert.deepEqual(r2, { status: 'unchanged' })
  assert.equal(
    h.state.codex.threads[0].engineProfileId,
    SLOT_B,
    'unchanged retry must reconcile local engineProfileId with server',
  )
  assert.equal(
    h.state.codex.threads[0].conversationId,
    null,
    'unchanged retry reconciling from different slot must clear stale conversationId',
  )
})

test('switchRoomAccount response arriving after room was replaced by a different clientBindingId does not mutate the new room', async () => {
  let resolveFetch
  const h = extractSwitchHarness({
    fetchImpl: () => new Promise(resolve => { resolveFetch = resolve }),
  })
  const pending = h.call('room-a', SLOT_B)

  // While switch is in flight, room-a is deleted and recreated with a different binding and active conversation.
  h.state.codex.threads = [makeRoom({ clientBindingId: 'binding-recreated-2', conversationId: 'conv-new-99', engineProfileId: 'codex-default' })]

  resolveFetch({ status: 'switched', clientThreadId: 'binding-1', engineProfileId: SLOT_B })
  await pending
  assert.equal(
    h.state.codex.threads[0].engineProfileId,
    'codex-default',
    'late response for old clientBindingId must not overwrite recreated room engineProfileId',
  )
  assert.equal(
    h.state.codex.threads[0].conversationId,
    'conv-new-99',
    'late response for old clientBindingId must not clear recreated room conversationId',
  )
})
