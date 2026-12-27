import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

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

function makeDeltaHarness() {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const syncSrc = extractRange('    function syncProtocolRun(', '    async function requireClaudeContext(');
  const emitSrc = extractRange('    let syncOpenConversation = null;', '    const update = (patch) => {');
  const dispatchSrc = extractRange(
    "            if (run && (event.event === 'message.delta' || event.event === 'summary.delta') && state?.codex) {",
    '            state.noteChatAttention?.(event, run);',
  );
  const state = {
    hudOpen: true, hudApp: 'chat',
    codex: {
      threads: [{ id: 'a', messages: [], unreadCount: 0, updatedAt: 10 }],
      activeThreadId: 'a', hudView: 'list', liveRevision: 0,
    },
  };
  const frames = new Map();
  let frameId = 0;
  const window = {
    requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
  };
  const seen = [];
  const listeners = [codex => seen.push([
    codex._lifecycleEmitMeta?.eventName ?? null,
    codex._lifecycleEmitMeta?.messageId ?? null,
    codex._deltaEmitBatch?.kind ?? null,
  ])];
  // Preserve the real projection, event stamping, scheduling and listener delivery.
  // Native bindings, persistence and panels are outside the test boundary.
  const dispatch = new Function('state', 'window', 'listeners', 'ChatState', `
    const normalizeThreads = () => {};
    const memoReadWatches = new Map();
    const taskAnswers = null;
    const document = { getElementById: () => null };
    const renderCodexActivityPanel = () => {};
    const scheduleDeskSessionSave = () => {};
    const findThreadIndexById = id => state.codex.threads.findIndex(t => t.id === id);
    const getCodexThreadById = (codex, id) => codex.threads.find(t => t.id === id) || null;
    const bindMessageToThread = () => {};
    const attachMemoRepliesFromRun = () => {};
    const SELF_MEMBER = '나';
    const protocol = {};
    ${helperSrc}
    ${syncSrc}
    ${emitSrc}
    return (event, run) => { ${dispatchSrc} };
  `)(state, window, listeners, {
    ...ChatState,
    nativeBindingHeld: () => false,
    nativeBindingForRun: () => ({}),
  });
  return { codex: state.codex, dispatch, frames, seen };
}

function checkDelta(kind, fault) {
  const { codex, dispatch, frames, seen } = makeDeltaHarness();
  const message = { id: 'm', role: 'assistant', content: 'partial' };
  const run = { localThreadId: 'a', conversationId: 'c', runId: 'r', messages: [message] };
  const send = event => dispatch({ event, itemId: 'm' }, run);
  // Deliberate boundary faults, not assertions about accepted SSE wire data.
  if (fault === 'activities') {
    run.activities = {};
    assert.throws(() => send(kind), TypeError);
    delete run.activities;
  } else if (fault === 'content') {
    const error = new Error('content');
    Object.defineProperty(message, 'content', { get() { throw error; }, enumerable: true });
    assert.throws(() => send(kind), caught => caught === error);
  } else {
    send(kind);
    assert.equal(codex._pendingDeltaEmit.kind, kind === 'message.delta' ? 'message.delta' : 'delta');
    assert.deepEqual([...codex._pendingDeltaEmit.messageIds], ['m']);
  }
  assert.equal(frames.size, fault ? 0 : 1);
  assert.equal(seen.length, 0);
  assert.equal(codex.threads[0].unreadCount, 0);
  const stale = codex._activeDeltaEvent;
  run.messages = [{ id: 'm', role: 'assistant', content: 'answer' }];
  send('message.completed');
  const immediate = seen.slice();
  // Flush a wrongly scheduled frame as well: a later delta is not a completion.
  const queued = [...frames.values()];
  frames.clear();
  for (const fn of queued) fn();
  assert.deepEqual(immediate, [['message.completed', 'm', null]], 'completion must reach listeners immediately');
  assert.deepEqual(seen, immediate, 'completion must not be followed by a stale delta');
  assert.equal(queued.length, 0);
  assert.equal(stale, null);
  assert.equal(codex._activeLifecycleEvent, null);
  assert.equal(codex._pendingDeltaEmit ?? null, null);
  assert.equal(codex.threads[0].unreadCount, 1);
}

for (const kind of ['message.delta', 'summary.delta']) {
  test(`${kind}: normal coalescing and malformed activities preserve the next completion`, () => {
    checkDelta(kind, null);
    checkDelta(kind, 'activities');
  });
  test(`${kind}: throwing content getter cannot divert the next completion`, () => {
    checkDelta(kind, 'content');
  });
}
