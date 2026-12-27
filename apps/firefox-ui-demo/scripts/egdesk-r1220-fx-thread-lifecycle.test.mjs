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
function setup() {
  const state = {
    hudOpen: true, hudApp: 'chat',
    codex: {
      activeThreadId: 'a', hudView: 'list', liveRevision: 0,
      threads: [{ id: 'a', messages: [], unreadCount: 2, updatedAt: 10 }],
    },
  };
  const message = { id: 'm', role: 'assistant', content: 'answer', status: 'complete' };
  const run = { runId: 'r', conversationId: 'c', localThreadId: 'a', messages: [message] };
  const meta = { eventName: 'message.completed', run, messageId: 'm' };
  state.codex._activeLifecycleEvent = meta;
  return { c: state.codex, run, message, meta, sync: makeSyncHarness(state) };
}

test('exception before projection clears lifecycle metadata and does not consume the retry', () => {
  const { c, run, message, meta, sync } = setup();
  // Deliberately invalid at the function boundary, not a normal SSE payload.
  message.content = { toString: null };
  assert.throws(() => sync(run), TypeError);
  assert.equal(c._activeLifecycleEvent, null);
  assert.equal(c._countedUnreadMessages?.size || 0, 0);
  assert.equal(c.threads[0].unreadCount, 2);
  assert.deepEqual(c.threads[0].messages, []);
  message.content = 'answer';
  c._activeLifecycleEvent = meta;
  sync(run);
  assert.equal(c.threads[0].unreadCount, 3);
});

test('successful sync leaves metadata for emit and counts one background answer once', () => {
  const { c, run, meta, sync } = setup();
  sync(run);
  assert.equal(c._activeLifecycleEvent, meta);
  assert.equal(c.threads[0].unreadCount, 3);
  sync(run);
  assert.equal(c.threads[0].unreadCount, 3);
});
