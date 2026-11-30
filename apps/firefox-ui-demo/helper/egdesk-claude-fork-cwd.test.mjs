// Round k (Main, real window 22:41): a Claude branch must carry the source's working folder record, or its first send and every state check stop at
// NATIVE_CWD_UNVERIFIED ("The original working folder was not recorded"). Codex branches are unchanged (no cwd in their binding).
import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

function world(engineId) {
  const events = [], binds = []
  const store = {
    getConversationByNative: id => (id === 'src' ? { clientThreadId: 'ui-src' } : null),
    getConversation: () => null,
    listEvents: () => ({ events: [] }),
    createConversation: ({ clientThreadId }) => ({ clientThreadId, localConversationId: 'local-branch' }),
    appendEvent: event => events.push(event),
    bindNative: bind => binds.push(bind),
  }
  const engine = { id: engineId, capabilities: () => new Set(['threadFork']), forkThread: async () => ({ thread: { id: 'fork-1', forkedFromId: 'src' } }) }
  const chat = Object.assign(Object.create(CodexChatRuntime.prototype), {
    store, storeHealthy: true, threads: new Map(), locks: new Set(), runs: new Map(), threadEngines: new Map(), threadEngineProfiles: new Map(), threadSessions: new Map(),
    threadToolManifests: new Map([['src', []]]), threadResumeCwds: new Map(engineId === 'codex' ? [] : [['src', '/egdesk/engine-folders/empty']]),
    ownFolders: new Map([['src', '/person/project']]), browserRegisteredThreads: new Set(), boardNativeSpeakers: new Map(), toolProviders: [],
    assertStore: () => store, requestEngineRoute: () => ({ engineId, engineProfileId: `${engineId}-default` }), operationSlot: () => null,
    assertNativeAccount: () => null, isSavedBoardTarget: () => false, engineOf: () => engine, assertReady: () => {}, engineOwnerHash: () => 'owner', epochOf: () => 1,
    checkNativeAudience: () => {}, engineRecord: () => ({ id: engineId, engineProfileId: `${engineId}-default` }), now: () => 5,
  })
  return { chat, events, binds }
}

test('a Claude branch records the source folder in its binding and in the resume map; the person\'s folder (own tools) follows it', async () => {
  const w = world('claude')
  const out = await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch' })
  assert.equal(out.conversationId, 'fork-1')
  assert.equal(w.events[0].event, 'native.thread.bound')
  assert.equal(w.events[0].details.cwd, '/egdesk/engine-folders/empty')
  assert.equal(w.chat.threadResumeCwds.get('fork-1'), '/egdesk/engine-folders/empty')
  assert.equal(w.chat.ownFolders.get('fork-1'), '/person/project')
})

test('a Codex branch is as before: no cwd in its binding, no resume folder', async () => {
  const w = world('codex')
  await w.chat.fork({ conversationId: 'src', clientThreadId: 'ui-branch' })
  assert.equal(Object.hasOwn(w.events[0].details, 'cwd'), false)
  assert.equal(w.chat.threadResumeCwds.has('fork-1'), false)
})
