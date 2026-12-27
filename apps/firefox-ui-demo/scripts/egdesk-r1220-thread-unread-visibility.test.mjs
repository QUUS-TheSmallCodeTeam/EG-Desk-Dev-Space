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

function makeSyncHarness(state, overrides = {}) {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const syncSrc = extractRange('    function syncProtocolRun(', '    async function requireClaudeContext(');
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
    projectRunMessages: overrides.projectRunMessages || ((msgs, run) => [...msgs, ...(run.messages || [])]),
    mergeLocalChatMessages: (msgs, next) => next,
  };
  return new Function(
    'state', 'memoReadWatches', 'protocol', 'findThreadIndexById', 'getCodexThreadById',
    'observeMemoReadWatch', 'bindMessageToThread', 'attachMemoRepliesFromRun', 'ChatState', 'SELF_MEMBER',
    `${helperSrc}\n${syncSrc}\nreturn syncProtocolRun;`,
  )(
    state, memoReadWatches, protocol, findThreadIndexById, getCodexThreadById,
    observeMemoReadWatch, bindMessageToThread, attachMemoRepliesFromRun, ChatState, '나',
  );
}

test('live assistant message.completed increments unreadCount when Chat HUD is closed or on another app, but not when docked on canvas or viewing chat HUD', () => {
  const state = {
    hudOpen: false,
    hudApp: 'chat',
    codex: {
      chatDockMode: 'hud',
      chatCardEntityId: null,
      activeThreadId: 't1',
      hudView: 'conversation',
      liveRevision: 1,
      threads: [
        { id: 't1', type: 'dm', title: 'A', updatedAt: 1000, unreadCount: 0, conversationId: 'conv-1', messages: [] },
      ],
    },
  };
  const syncProtocolRun = makeSyncHarness(state);

  // 1. HUD closed -> unreadCount increments
  const r1 = { runId: 'r1', conversationId: 'conv-1', localThreadId: 't1', messages: [{ id: 'm1', role: 'assistant', content: 'while closed', status: 'complete' }] };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm1', runId: 'r1', conversationId: 'conv-1', run: r1 };
  syncProtocolRun(r1, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 1, 'closed HUD must increment unreadCount on active thread');

  // 2. HUD open on another app -> unreadCount increments
  state.hudOpen = true;
  state.hudApp = 'settings';
  const r2 = { runId: 'r2', conversationId: 'conv-1', localThreadId: 't1', messages: [{ id: 'm2', role: 'assistant', content: 'while settings', status: 'complete' }] };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm2', runId: 'r2', conversationId: 'conv-1', run: r2 };
  syncProtocolRun(r2, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 2, 'non-chat HUD app must increment unreadCount');

  // 3. HUD closed, but Chat docked on canvas -> actively viewed, unreadCount stays unchanged
  state.hudOpen = false;
  state.codex.chatDockMode = 'canvas';
  const r3 = { runId: 'r3', conversationId: 'conv-1', localThreadId: 't1', messages: [{ id: 'm3', role: 'assistant', content: 'on canvas', status: 'complete' }] };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm3', runId: 'r3', conversationId: 'conv-1', run: r3 };
  syncProtocolRun(r3, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 2, 'canvas-docked chat must count as viewed even when hudOpen is false');

  // 4. HUD open on chat -> actively viewed, unreadCount stays unchanged
  state.codex.chatDockMode = 'hud';
  state.hudOpen = true;
  state.hudApp = 'chat';
  const r4 = { runId: 'r4', conversationId: 'conv-1', localThreadId: 't1', messages: [{ id: 'm4', role: 'assistant', content: 'in chat hud', status: 'complete' }] };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm4', runId: 'r4', conversationId: 'conv-1', run: r4 };
  syncProtocolRun(r4, { liveEvent: true });
  assert.equal(state.codex.threads[0].unreadCount, 2, 'open chat HUD viewing active conversation stays at unreadCount 2');
});

test('syncProtocolRun clears _activeLifecycleEvent if an exception is thrown before emit()', () => {
  const state = {
    hudOpen: true,
    hudApp: 'chat',
    codex: {
      activeThreadId: 't1',
      hudView: 'conversation',
      liveRevision: 1,
      threads: [
        { id: 't1', type: 'dm', title: 'A', updatedAt: 1000, unreadCount: 0, conversationId: 'conv-1', messages: [] },
      ],
    },
  };
  const syncProtocolRun = makeSyncHarness(state, {
    projectRunMessages: () => { throw new Error('projection boom'); },
  });
  const r1 = { runId: 'r1', conversationId: 'conv-1', localThreadId: 't1', messages: [{ id: 'm1', role: 'assistant', content: 'boom', status: 'complete' }] };
  state.codex._activeLifecycleEvent = { eventName: 'message.completed', messageId: 'm1', runId: 'r1', conversationId: 'conv-1', run: r1 };
  assert.throws(() => syncProtocolRun(r1, { liveEvent: true }), /projection boom/);
  assert.equal(state.codex._activeLifecycleEvent, null, '_activeLifecycleEvent must be cleared when syncProtocolRun throws');
});
