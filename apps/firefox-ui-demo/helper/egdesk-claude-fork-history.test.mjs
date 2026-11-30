// Round k (L89): a Claude branch (engine without nativeHistory) shows the source's saved messages up to the branch point; Codex branches copy nothing.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

const T = 1_700_000_000_000
function world(engineId, capabilities) {
  const dir = realpathSync.native(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-fork-history-')))
  const store = openChatStore({ dataDir: dir, ownerScope: 'desktop/fork-history' })
  store.createConversation({ clientThreadId: 'ui-src', createdAt: T })
  store.bindNative({ clientThreadId: 'ui-src', conversationId: 'src' })
  const run = (n, ask, answer) => store.appendEvent({
    clientThreadId: 'ui-src', eventKey: `run-${n}`, ts: T + n * 10, event: 'run.checkpoint', requestId: `req-${n}`, runId: `turn-${n}`, localRunId: `lr-${n}`,
    runCheckpoint: { conversationId: 'src', runId: `turn-${n}`, requestId: `req-${n}`, status: 'completed', messages: [
      { id: `u${n}`, role: 'user', text: ask, phase: null, status: 'complete' },
      { id: `a${n}`, role: 'assistant', text: answer, phase: 'final_answer', status: 'complete', completionConfirmed: true },
    ], activities: [], artifacts: [] },
  })
  run(1, '내 이름은 민수', '알겠어요 민수')
  run(2, '두 번째 질문', '두 번째 답')
  run(3, '세 번째 질문', '세 번째 답')
  const engine = { id: engineId, capabilities: () => new Set(capabilities), forkThread: async () => ({ thread: { id: 'fork-1', forkedFromId: 'src' } }) }
  const chat = Object.assign(Object.create(CodexChatRuntime.prototype), {
    store, storeHealthy: true, threads: new Map(), locks: new Set(), runs: new Map(), threadEngines: new Map(), threadEngineProfiles: new Map(), threadSessions: new Map(),
    threadToolManifests: new Map([['src', []]]), threadResumeCwds: new Map(), ownFolders: new Map(), browserRegisteredThreads: new Set(), boardNativeSpeakers: new Map(), toolProviders: [],
    assertStore: () => store, requestEngineRoute: () => ({ engineId, engineProfileId: `${engineId}-default` }), operationSlot: () => null,
    assertNativeAccount: () => null, isSavedBoardTarget: () => false, engineOf: () => engine, assertReady: () => {}, engineOwnerHash: () => 'owner', epochOf: () => 1,
    checkNativeAudience: () => {}, engineRecord: () => ({ id: engineId, engineProfileId: `${engineId}-default` }), now: () => T + 1000,
  })
  return { chat, store, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}
const texts = (store, id) => store.listMessages(id, { limit: 100 }).messages.map(m => m.text)

test('Claude branch without fromTurnId copies every saved message, marked as copies', async t => {
  const w = world('claude', ['threadFork']); t.after(w.done)
  await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch' })
  const got = w.store.listMessages('ui-branch', { limit: 100 }).messages
  assert.deepEqual(got.map(m => m.text), ['내 이름은 민수', '알겠어요 민수', '두 번째 질문', '두 번째 답', '세 번째 질문', '세 번째 답'])
  assert.ok(got.every(m => m.forkCopy === true && !m.messageId))
  assert.equal(w.store.getConversation('ui-branch').conversationId, 'fork-1')
})

test('Claude branch with fromTurnId stops at that turn\'s answer', async t => {
  const w = world('claude', ['threadFork']); t.after(w.done)
  await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch', fromTurnId: 'turn-2' })
  assert.deepEqual(texts(w.store, 'ui-branch'), ['내 이름은 민수', '알겠어요 민수', '두 번째 질문', '두 번째 답'])
})

test('Codex branch (or any engine with nativeHistory) copies nothing', async t => {
  for (const [id, caps] of [['codex', ['threadFork']], ['claude', ['threadFork', 'nativeHistory']]]) {
    const w = world(id, caps)
    await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch', fromTurnId: 'turn-2' })
    assert.deepEqual(texts(w.store, 'ui-branch'), [])
    w.done()
  }
})

test('a failing copy never fails the branch', async t => {
  const w = world('claude', ['threadFork']); t.after(w.done)
  w.store.listMessages = () => { throw new Error('boom') }
  const out = await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch' })
  assert.equal(out.conversationId, 'fork-1')
})

test('the screen reads the branch: normalized local history carries the copied messages', async t => {
  const { normalizeLocalHistoryPage, hydrateLocalChatThread } = await import('../overlay/resources/EGDeskChatState.sys.mjs')
  const w = world('claude', ['threadFork']); t.after(w.done)
  await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch', fromTurnId: 'turn-1' })
  const page = w.chat.getLocalHistory({ clientThreadId: 'ui-branch' })
  const normalized = normalizeLocalHistoryPage(page, 'ui-branch')
  const thread = hydrateLocalChatThread({ id: 'ui-branch', messages: [] }, normalized, {})
  assert.deepEqual(thread.messages.map(m => m.text), ['내 이름은 민수', '알겠어요 민수'])
})
