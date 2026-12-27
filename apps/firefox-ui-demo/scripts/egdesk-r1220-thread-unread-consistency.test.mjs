import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ucJsPath = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const ucJs = fs.readFileSync(ucJsPath, 'utf8');

function extractRange(startMarker, endMarker) {
  const start = ucJs.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = ucJs.indexOf(endMarker, start);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return ucJs.slice(start, end);
}

test('selectThread with openConversation:false preserves unreadCount while openConversation:true clears it', () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const selectSrc = extractRange('      selectThread(threadId, options = {}) {', '      detachBoardThread() {');
  const state = {
    boardRoomSelectionRevision: 0,
    codex: {
      activeThreadId: 't-a',
      conversationId: null,
      detachedBoardThread: false,
      activityRoomGeneration: 0,
      hudView: 'list',
      draft: '',
      threadDrafts: {},
      threads: [
        { id: 't-a', type: 'dm', title: 'A', updatedAt: 1000, unreadCount: 0, messages: [] },
        { id: 't-b', type: 'group', title: 'B', updatedAt: 2000, unreadCount: 3, messages: [] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const getCodexThreadDraft = (codex, id) => codex.threadDrafts[id] || '';
  const observeMemoReadWatch = () => {};
  const emit = () => {};
  const refreshConversation = async () => null;
  const ensureNativeReadyForSend = async () => null;
  const syncBoardMembers = async () => {};

  const bridge = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'getCodexThreadById',
    'getCodexThreadDraft', 'observeMemoReadWatch', 'emit', 'refreshConversation',
    'ensureNativeReadyForSend', 'syncBoardMembers', 'SELF_MEMBER',
    `${helperSrc}\nreturn {\nrefreshRoomProjectDefault: async () => null,\n${selectSrc}\n};`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    getCodexThreadDraft, observeMemoReadWatch, emit, refreshConversation,
    ensureNativeReadyForSend, syncBoardMembers, '나',
  );

  bridge.selectThread('t-b', { openConversation: false });
  assert.equal(state.codex.activeThreadId, 't-b');
  assert.equal(state.codex.hudView, 'list');
  assert.equal(state.codex.threads.find((t) => t.id === 't-b').unreadCount, 3, 'openConversation:false must not clear unreadCount');

  bridge.selectThread('t-b', { openConversation: true });
  assert.equal(state.codex.hudView, 'conversation');
  assert.equal(state.codex.threads.find((t) => t.id === 't-b').unreadCount, 0, 'openConversation:true clears unreadCount');
});

test('live assistant message.completed increments unreadCount idempotently only when room is not viewed', () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const syncSrc = extractRange('    function syncProtocolRun(', '    async function requireClaudeContext(');
  const state = {
    codex: {
      activeThreadId: 't-a',
      hudView: 'conversation',
      liveRevision: 1,
      threads: [
        { id: 't-a', type: 'dm', title: 'A', updatedAt: 1000, unreadCount: 0, conversationId: 'conv-a', messages: [] },
        { id: 't-b', type: 'dm', title: 'B', updatedAt: 1000, unreadCount: 0, conversationId: 'conv-b', messages: [] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const protocol = {};
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const observeMemoReadWatch = () => {};
  const bindMessageToThread = () => {};
  const attachMemoRepliesFromRun = () => {};
  const ChatState = {
    clientThreadBinding: (t) => t?.id || null,
    nativeBindingHeld: () => false,
    observePersistentBinding: () => true,
    nativeBindingForRun: () => ({}),
    projectRunMessages: (msgs, run) => [...msgs, ...(run.messages || [])],
    mergeLocalChatMessages: (msgs, next) => next,
  };

  const syncProtocolRun = new Function(
    'state', 'memoReadWatches', 'protocol', 'findThreadIndexById', 'getCodexThreadById',
    'observeMemoReadWatch', 'bindMessageToThread', 'attachMemoRepliesFromRun', 'ChatState', 'SELF_MEMBER',
    `${helperSrc}\n${syncSrc}\nreturn syncProtocolRun;`,
  )(
    state, memoReadWatches, protocol, findThreadIndexById, getCodexThreadById,
    observeMemoReadWatch, bindMessageToThread, attachMemoRepliesFromRun, ChatState, '나',
  );

  // 1. Live assistant message.completed in background room t-b increments unreadCount to 1
  const runB1 = {
    runId: 'r1',
    conversationId: 'conv-b',
    localThreadId: 't-b',
    messages: [{ id: 'm1', role: 'assistant', content: '답변 도착', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm1', runId: 'r1', conversationId: 'conv-b', run: runB1 };
  syncProtocolRun(runB1, { liveEvent: true });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'background room gets unreadCount +1 on live assistant message.completed');

  // 2. Duplicate replay of same message (now with localMessageId) does NOT double-count
  const runB1Replay = {
    runId: 'r1',
    conversationId: 'conv-b',
    localThreadId: 't-b',
    messages: [{ id: 'm1', localMessageId: 'lm-1', role: 'assistant', content: '답변 도착', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm1', runId: 'r1', conversationId: 'conv-b', run: runB1Replay };
  syncProtocolRun(runB1Replay, { liveEvent: true });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'duplicate replay must not increment unreadCount');

  // 3. run.completed, user reply, notice, empty content, and liveEvent:false add 0
  state.codex._activeLifecycleEvent = { eventName: 'run.completed', messageId: null, runId: 'r1', conversationId: 'conv-b', run: runB1 };
  syncProtocolRun(runB1, { liveEvent: true });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'run.completed must not increment unreadCount');

  const runUser = {
    runId: 'r1',
    conversationId: 'conv-b',
    localThreadId: 't-b',
    messages: [{ id: 'u1', role: 'user', content: '내 답장', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'u1', runId: 'r1', conversationId: 'conv-b', run: runUser };
  syncProtocolRun(runUser, { liveEvent: true });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'user message.completed must not increment unreadCount');

  const runNotice = {
    runId: 'r1',
    conversationId: 'conv-b',
    localThreadId: 't-b',
    messages: [{ id: 'n1', role: 'assistant', presentation: 'notice', content: '안내', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'n1', runId: 'r1', conversationId: 'conv-b', run: runNotice };
  syncProtocolRun(runNotice, { liveEvent: true });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'notice message must not increment unreadCount');

  const runHist = {
    runId: 'r2',
    conversationId: 'conv-b',
    localThreadId: 't-b',
    messages: [{ id: 'm2', role: 'assistant', content: '과거 답변', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm2', runId: 'r2', conversationId: 'conv-b', run: runHist };
  syncProtocolRun(runHist, { liveEvent: false });
  assert.equal(state.codex.threads[1].unreadCount, 1, 'liveEvent:false must never increment unreadCount');

  // 4. Active room in conversation view gets 0; later replay after switching away still gets 0
  const runA1 = {
    runId: 'ra1',
    conversationId: 'conv-a',
    localThreadId: 't-a',
    messages: [{ id: 'ma1', role: 'assistant', content: '보고 있는 답변', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'ma1', runId: 'ra1', conversationId: 'conv-a', run: runA1 };
  syncProtocolRun(runA1, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 0, 'actively viewed conversation stays at unreadCount 0');

  state.codex.hudView = 'list';
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'ma1', runId: 'ra1', conversationId: 'conv-a', run: runA1 };
  syncProtocolRun(runA1, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 0, 'replaying an already-seen utterance after returning to list adds 0');

  // 5. New assistant message while user is on list view (even for activeThreadId) increments unreadCount
  const runA2 = {
    runId: 'ra2',
    conversationId: 'conv-a',
    localThreadId: 't-a',
    messages: [{ id: 'ma2', role: 'assistant', content: '목록 볼 때 온 새 답변', status: 'complete' }],
  };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'ma2', runId: 'ra2', conversationId: 'conv-a', run: runA2 };
  syncProtocolRun(runA2, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 1, 'new reply while hudView is list increments unreadCount');
});
