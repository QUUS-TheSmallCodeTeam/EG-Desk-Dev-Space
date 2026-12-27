import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';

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

function makeHarness({ threads, fetchJson }) {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const historySrc = extractRange('    async function listLocalHistoryThreads() {', '    const scheduleReconnect = () => {');
  const deleteSrc = extractRange('      deleteThread(threadId) {', '      openFreshRoomAfterAccountHold(threadId) {');

  const state = {
    agenda: { activeAgendaId: null },
    codex: {
      activeThreadId: threads[0]?.id || null,
      conversationId: null,
      detachedBoardThread: false,
      hudView: 'list',
      draft: '',
      threadDrafts: {},
      messageThreadMap: {},
      threadMenu: null,
      memberMenu: null,
      error: null,
      localHistoryBootReady: true,
      localHistoryStatus: 'idle',
      localHistoryError: null,
      legacyChatBackupKey: null,
      legacyChatBackupRequired: false,
      liveRevision: 1,
      authStatus: { isLoggedIn: true },
      threads: structuredClone(threads),
    },
  };
  const memoReadWatches = new Map();
  const boardRoomWrites = new Map();
  const boardMembersChecked = new Set();
  const boardMembersUnsaved = new Set();
  const boardBindUnsaved = new Set();
  const boardForgetWaits = new Map();
  const ForgetQueue = () => ({ enqueue: () => true, pending: () => [] });
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const getActiveCodexThread = (codex) => getCodexThreadById(codex, codex.activeThreadId);
  const getCodexThreadDraft = (codex, id) => codex.threadDrafts[id] || '';
  const observeMemoReadWatch = () => {};
  const emit = () => {};
  const update = (patch) => Object.assign(state.codex, patch);
  const BoardAgents = { threadBoardId: () => null };

  const api = new Function(
    'state', 'memoReadWatches', 'boardRoomWrites', 'boardMembersChecked',
    'boardMembersUnsaved', 'boardBindUnsaved', 'boardForgetWaits', 'ForgetQueue',
    'findThreadIndexById', 'getCodexThreadById', 'getActiveCodexThread', 'getCodexThreadDraft',
    'observeMemoReadWatch', 'emit', 'update', 'fetchJson', 'ChatState', 'BoardThread',
    'ThreadRouting', 'BoardAgents', 'SELF_MEMBER', 'codexProfileCatalog',
    'initialDefaultThreadId', 'chatBindingNonce', 'createCodexThread', 'window', 'console', 'TAG',
    `let legacyHistoryRecords = [], localLoadPromise = null, lastLocalLoadAt = 0, localRetryTimer = null, localRetryBudget = 1, localAutoRetryEligible = false;
     const confirmedLegacyImports = new Set();
     ${helperSrc}
     ${historySrc}
     const bridge = {
       ${deleteSrc}
     };
     return { loadLocalHistory, deleteThread: (...a) => bridge.deleteThread(...a) };`,
  )(
    state, memoReadWatches, boardRoomWrites, boardMembersChecked,
    boardMembersUnsaved, boardBindUnsaved, boardForgetWaits, ForgetQueue,
    findThreadIndexById, getCodexThreadById, getActiveCodexThread, getCodexThreadDraft,
    observeMemoReadWatch, emit, update, fetchJson, ChatState, BoardThread,
    ThreadRouting, BoardAgents, '나', { profiles: [] },
    null, () => 'nonce', (type, title) => ({ type, title, messages: [] }),
    { confirm: () => true, setTimeout: () => 0, clearTimeout: () => {} }, { warn() {} }, 'test',
  );

  return { state, api };
}

test('deleting an unhydrated room (localConversationId:null) blocks its in-flight/old response without permanently blocking a brand-new generation', async () => {
  let phase = 'inflight';
  const detailStarted = Promise.withResolvers();
  const detailGate = Promise.withResolvers();
  const futureTs = Date.now() + 60000;

  const h = makeHarness({
    threads: [
      { id: 't1', type: 'dm', title: 'Unhydrated', updatedAt: 1000, localConversationId: null, messages: [] },
      { id: 't2', type: 'dm', title: 'Keep', updatedAt: 2000, localConversationId: 'lc-2', messages: [] },
    ],
    fetchJson: async (url) => {
      if (url === '/chat/history/threads?limit=100') {
        if (phase === 'inflight') {
          return {
            protocolVersion: 1,
            hasMore: false,
            threads: [
              { clientThreadId: 't1', localConversationId: 'lc-old', title: 'Old', createdAt: 1000, updatedAt: 1000 },
              { clientThreadId: 't2', localConversationId: 'lc-2', title: 'Keep', createdAt: 2000, updatedAt: 2000 },
            ],
          };
        }
        return {
          protocolVersion: 1,
          hasMore: false,
          threads: [
            { clientThreadId: 't1', localConversationId: 'conv-brand-new', title: 'Brand New', createdAt: futureTs, updatedAt: futureTs },
            { clientThreadId: 't2', localConversationId: 'lc-2', title: 'Keep', createdAt: 2000, updatedAt: 2000 },
          ],
        };
      }
      if (url.includes('clientThreadId=t1&')) {
        if (phase === 'inflight') {
          detailStarted.resolve();
          await detailGate.promise;
          return {
            protocolVersion: 1,
            hasMore: false,
            thread: { clientThreadId: 't1', localConversationId: 'lc-old', title: 'Old', createdAt: 1000, updatedAt: 1000 },
            events: [],
            messages: [{ id: 'm-old', localMessageId: 'lm-old', role: 'assistant', content: 'stale', status: 'complete', createdAt: 1000 }],
            runs: [],
          };
        }
        return {
          protocolVersion: 1,
          hasMore: false,
          thread: { clientThreadId: 't1', localConversationId: 'conv-brand-new', title: 'Brand New', createdAt: futureTs, updatedAt: futureTs },
          events: [],
          messages: [{ id: 'm-new', localMessageId: 'lm-new', role: 'assistant', content: 'fresh', status: 'complete', createdAt: futureTs }],
          runs: [],
        };
      }
      return {
        protocolVersion: 1,
        hasMore: false,
        thread: { clientThreadId: 't2', localConversationId: 'lc-2', title: 'Keep', createdAt: 2000, updatedAt: 2000 },
        events: [],
        messages: [],
        runs: [],
      };
    },
  });

  // 1. Delete unhydrated t1 while scan 1 is in flight -> scan 1 must NOT resurrect old t1
  const load1 = h.api.loadLocalHistory();
  await detailStarted.promise;
  h.api.deleteThread('t1', { confirmed: true });
  detailGate.resolve();
  assert.equal(await load1, true);
  assert.equal(h.state.codex.threads.some((t) => t.id === 't1'), false, 'in-flight old generation must not resurrect deleted unhydrated room');

  // 2. Subsequent scan with a genuinely new generation conv-brand-new MUST hydrate
  phase = 'brand-new';
  assert.equal(await h.api.loadLocalHistory([], { force: true }), true);
  const restored = h.state.codex.threads.find((t) => t.id === 't1');
  assert.ok(restored, 'brand-new generation after unhydrated delete must not be permanently blocked');
  assert.equal(restored.localConversationId, 'conv-brand-new');
});

test('deleting a room with a separate clientBindingId also blocks resurrection under its binding key', async () => {
  const detailStarted = Promise.withResolvers();
  const detailGate = Promise.withResolvers();

  const h = makeHarness({
    threads: [
      { id: 't3', clientBindingId: 'temp-bind-3', type: 'dm', title: 'Temp', updatedAt: 1000, localConversationId: 'lc-temp-3', messages: [] },
      { id: 't2', type: 'dm', title: 'Keep', updatedAt: 2000, localConversationId: 'lc-2', messages: [] },
    ],
    fetchJson: async (url) => {
      if (url === '/chat/history/threads?limit=100') {
        return {
          protocolVersion: 1,
          hasMore: false,
          threads: [
            { clientThreadId: 'temp-bind-3', localConversationId: 'lc-temp-3', title: 'Temp', createdAt: 1000, updatedAt: 1000 },
            { clientThreadId: 't2', localConversationId: 'lc-2', title: 'Keep', createdAt: 2000, updatedAt: 2000 },
          ],
        };
      }
      if (url.includes('clientThreadId=temp-bind-3&')) {
        detailStarted.resolve();
        await detailGate.promise;
        return {
          protocolVersion: 1,
          hasMore: false,
          thread: { clientThreadId: 'temp-bind-3', localConversationId: 'lc-temp-3', title: 'Temp', createdAt: 1000, updatedAt: 1000 },
          events: [],
          messages: [{ id: 'm3', localMessageId: 'lm3', role: 'assistant', content: 'ghost', status: 'complete', createdAt: 1000 }],
          runs: [],
        };
      }
      return {
        protocolVersion: 1,
        hasMore: false,
        thread: { clientThreadId: 't2', localConversationId: 'lc-2', title: 'Keep', createdAt: 2000, updatedAt: 2000 },
        events: [],
        messages: [],
        runs: [],
      };
    },
  });

  const loadPromise = h.api.loadLocalHistory();
  await detailStarted.promise;
  h.api.deleteThread('t3', { confirmed: true });
  detailGate.resolve();
  assert.equal(await loadPromise, true);
  assert.equal(h.state.codex.threads.some((t) => t.id === 'temp-bind-3' || t.id === 't3'), false, 'binding key response must not resurrect deleted room');
});
