// Verifies that a freshly created saved Codex Agent room does not stay locked in `live-unverified`
// after its first turn completes, while keeping the security rule ("never auto-bind an archived foreign-account room") intact.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function cut(from, to) {
  const a = surface.indexOf(from);
  const b = surface.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `missing slice ${from}`);
  return surface.slice(a, b);
}

const helperSrc = cut('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
const syncSrc = cut('    function syncProtocolRun(', '    async function requireClaudeContext(');
const refreshSrc = cut('    async function refreshConversation(', '    const syncPristineDefaultRoomTitle =');
const selectSrc = cut('      selectThread(threadId, options = {}) {', '      detachBoardThread() {');
const ssePostSyncBlock = cut(
  '            if (run) { syncProtocolRun(run); emit(); }',
  '            // CTX-04: tool results can change tracked sources;',
);

function buildFixture() {
  const accountEmail = 'qa\x40example.invalid';
  const authStatus = { isLoggedIn: true, authMode: 'chatgpt', accountEmail, identityStatus: 'verified' };
  const engines = [{
    id: 'codex', label: 'Codex', status: 'ready', version: '0.171.0-alpha.13',
    profiles: [{
      id: 'codex-default', label: 'ChatGPT', credentialStore: 'shared-user-default',
      active: true, owned: false, status: 'available',
      auth: { status: 'signedIn', method: 'chatgpt', account: accountEmail, planType: 'plus' },
    }],
  }];
  const profileEngines = ChatState.profileEngineMap([{ id: 'jian', engine: 'codex', lifecycle: 'active', activeRevision: 1 }]);
  const protocol = ChatState.createChatProtocolState();
  const thread = {
    id: 'room-sea', type: 'dm', title: '지안 · 바다산업 배선',
    profileEnabled: true, agentProfileId: 'jian', engineId: 'codex',
    conversationId: null, bindingAccountKey: null, bindingState: 'fresh',
    createdAt: 1000, updatedAt: 1000, unreadCount: 0, messages: [],
  };
  const state = {
    codex: {
      activeThreadId: thread.id,
      conversationId: null,
      detachedBoardThread: false,
      hudView: 'conversation',
      activityRoomGeneration: 1,
      liveRevision: 1,
      connected: true,
      authStatus,
      codexAccountKey: ChatState.codexAccountKey(authStatus),
      engines,
      profileEngines,
      chatProtocol: protocol,
      threads: [thread],
      threadDrafts: { [thread.id]: '' },
      draft: '',
    },
  };
  const fetches = [];
  let snapshotRun = null;
  const fetchJson = async (url, init = {}) => {
    fetches.push({ url, method: init.method || 'GET' });
    if (url.startsWith('/chat/state?conversationId=')) {
      return {
        protocolVersion: 2, streamId: 'stream-1', seq: 2, lastSeq: 2,
        connection: 'online', conversationId: snapshotRun.conversationId,
        runs: [snapshotRun], truncated: false, historyComplete: true,
      };
    }
    throw new Error(`unexpected fetch: ${init.method || 'GET'} ${url}`);
  };
  const refreshing = new Map();
  const sandbox = {
    state, protocol, refreshing, ChatState, SELF_MEMBER: '나',
    memoReadWatches: new Map(),
    findThreadIndexById: id => state.codex.threads.findIndex(t => t.id === id),
    getCodexThreadById: (codex, id) => codex.threads.find(t => t.id === id) || null,
    getCodexThreadDraft: (codex, id) => codex.threadDrafts[id] || '',
    observeMemoReadWatch() {},
    bindMessageToThread() {},
    attachMemoRepliesFromRun() {},
    emit() {},
    watchMemoRead: () => ({ current: () => true, release() {} }),
    epochScope: { begin: () => ({ signal: { aborted: false } }), valid: () => true, finish() {} },
    ensureNativeReadyForSend: async () => true,
    syncBoardMembers: async () => {},
    fetchJson,
    threadBusy: () => false,
  };
  const api = vm.runInNewContext(
    `${helperSrc}\n${syncSrc}\n${refreshSrc}
    const bridge = {
      refreshRoomProjectDefault: async () => null,
      ${selectSrc}
    };
    const afterSseRun = (event, run) => {
      ${ssePostSyncBlock}
    };
    ({ syncProtocolRun, refreshConversation, bridge, afterSseRun });`,
    sandbox,
  );
  return {
    state, protocol, fetches, authStatus,
    room: () => state.codex.threads.find(t => t.id === thread.id),
    setSnapshotRun: r => { snapshotRun = r; },
    ...api,
  };
}

function runFirstOrdinarySavedAgentSend(f) {
  const room = f.room();
  const actor = ChatState.roomAccountScope(room, f.state.codex).accountKey;
  const requestId = 'req-first-1';
  const runtime = { engineId: 'codex', profileId: 'jian', profileRevision: 1 };
  ChatState.registerChatRequest(f.protocol, { requestId, clientThreadId: room.id, localThreadId: room.id }, f.authStatus, 'codex', actor);
  ChatState.buildChatRequest(room, '바다산업 배선 설치비 포함이야?', requestId, runtime);
  assert.equal(ChatState.persistentRuntimeMatches(room, runtime, f.state.codex), true);
  const identity = { requestId, clientThreadId: room.id, conversationId: 'cid-live-1', runId: 'run-1', answerId: 'cid-live-1/run-1' };
  const profileBinding = { profileId: 'jian', revision: 1, hash: 'rev-1-hash' };
  const accepted = ChatState.acceptChatRequest(f.protocol, { accepted: true, ...identity, profileBinding }, requestId);
  f.syncProtocolRun(accepted);
  const started = ChatState.reduceChatEvent(f.protocol, {
    type: 'chat.event', v: 2, provider: 'codex', streamId: 'stream-1', seq: 1, event: 'run.started',
    ...identity, details: { status: 'inProgress', profileBinding },
  });
  assert.ok(started, 'run.started event must reduce');
  f.syncProtocolRun(started);
  f.setSnapshotRun({
    ...identity, status: 'completed', profileBinding,
    accountIdentity: { ownerHash: 'owner-hash', status: 'verified' },
    engine: { id: 'codex', version: '0.171.0-alpha.13', engineProfileId: 'codex-default' },
  });
  return { identity, profileBinding };
}

test('SSE run.completed on a live-unverified first saved-Agent room fetches read-only /chat/state and verifies binding', async () => {
  const f = buildFixture();
  const { identity } = runFirstOrdinarySavedAgentSend(f);
  // Before run.completed + snapshot, ordinary first saved Agent is live-unverified (security contract intact).
  assert.equal(f.room().bindingState, 'live-unverified');
  assert.equal(ChatState.canResumeNativeThread(f.room(), f.authStatus, f.state.codex), false);

  const completedEvent = {
    type: 'chat.event', v: 2, provider: 'codex', streamId: 'stream-1', seq: 2, event: 'run.completed',
    ...identity, details: { status: 'completed' },
  };
  const completedRun = ChatState.reduceChatEvent(f.protocol, completedEvent);
  assert.ok(completedRun, 'run.completed event must reduce');
  f.afterSseRun(completedEvent, completedRun);
  // Allow the triggered async refreshConversation(room, false) to settle.
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(f.fetches.length, 1, 'must probe read-only /chat/state once after run.completed');
  assert.equal(f.fetches[0].method, 'GET');
  assert.equal(f.fetches[0].url, '/chat/state?conversationId=cid-live-1');
  assert.equal(f.room().bindingState, 'verified');
  assert.equal(f.room().bindingAccountKey, ChatState.codexAccountKey(f.authStatus));
  assert.equal(ChatState.canResumeNativeThread(f.room(), f.authStatus, f.state.codex), true);
});

test('selectThread re-entering a live-unverified room probes read-only /chat/state (never /chat/resume) and keeps foreign archived rooms blocked', async () => {
  const f = buildFixture();
  runFirstOrdinarySavedAgentSend(f);
  assert.equal(f.room().bindingState, 'live-unverified');

  // Re-entering the live-unverified room via selectThread must probe GET /chat/state, NOT bail out on POST /chat/resume.
  await f.bridge.selectThread(f.room().id);
  assert.equal(f.fetches.length, 1);
  assert.equal(f.fetches[0].method, 'GET');
  assert.equal(f.fetches[0].url, '/chat/state?conversationId=cid-live-1');
  assert.equal(f.room().bindingState, 'verified');
  assert.equal(ChatState.canResumeNativeThread(f.room(), f.authStatus, f.state.codex), true);

  // Security check: an archived foreign-account room (nativeBindingHeld) must NEVER be probed or auto-bound on selectThread.
  const foreign = {
    id: 'room-foreign', type: 'dm', title: '다른 계정 방',
    profileEnabled: true, agentProfileId: 'jian', engineId: 'codex',
    conversationId: null, bindingAccountKey: null, bindingState: 'quarantined',
    retainedNativeBinding: { conversationId: 'foreign-cid', clientThreadId: 'room-foreign', accountKey: 'codex:chatgpt:other\x40example.test', reason: 'identity-mismatch' },
    createdAt: 500, updatedAt: 500, unreadCount: 0, messages: [],
  };
  f.state.codex.threads.push(foreign);
  f.fetches.length = 0;
  await f.bridge.selectThread('room-foreign');
  assert.equal(f.fetches.length, 0, 'quarantined foreign room must never trigger /chat/state or /chat/resume');
  assert.equal(ChatState.nativeBindingHeld(f.state.codex.threads.find(t => t.id === 'room-foreign')), true);
});
