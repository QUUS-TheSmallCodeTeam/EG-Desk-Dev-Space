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

function makeDeleteRestoreHarness({ threads, legacyRecords = [], fetchJson }) {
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
      legacyChatBackupKey: 'backup-key-1',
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
  const forgotten = [];
  const ForgetQueue = () => ({
    enqueue: (id) => { forgotten.push(id); return true; },
    pending: () => [],
  });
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
    'initialLegacyRecords',
    `let legacyHistoryRecords = initialLegacyRecords, localLoadPromise = null, lastLocalLoadAt = 0, localRetryTimer = null, localRetryBudget = 1, localAutoRetryEligible = false;
     const confirmedLegacyImports = new Set();
     ${helperSrc}
     ${historySrc}
     const bridge = {
       ${deleteSrc}
     };
     return { loadLocalHistory, loadLocalHistoryThread, deleteThread: (...a) => bridge.deleteThread(...a), getLegacyRecords: () => legacyHistoryRecords };`,
  )(
    state, memoReadWatches, boardRoomWrites, boardMembersChecked,
    boardMembersUnsaved, boardBindUnsaved, boardForgetWaits, ForgetQueue,
    findThreadIndexById, getCodexThreadById, getActiveCodexThread, getCodexThreadDraft,
    observeMemoReadWatch, emit, update, fetchJson, ChatState, BoardThread,
    ThreadRouting, BoardAgents, '나', { profiles: [] },
    null, () => 'nonce', (type, title) => ({ type, title, messages: [] }),
    { confirm: () => true, setTimeout: () => 0, clearTimeout: () => {} }, { warn() {} }, 'test',
    structuredClone(legacyRecords),
  );

  return { state, api, forgotten };
}

test('in-flight detail response arriving after deleteThread does not resurrect the deleted room', async () => {
  const detailStarted = Promise.withResolvers();
  const detailGate = Promise.withResolvers();

  const h = makeDeleteRestoreHarness({
    threads: [
      { id: 'room-a', type: 'dm', title: 'A', updatedAt: 1000, localConversationId: 'lc-a', messages: [] },
      { id: 'room-b', type: 'dm', title: 'B', updatedAt: 2000, localConversationId: 'lc-b', messages: [] },
    ],
    fetchJson: async (url) => {
      if (url === '/chat/history/threads?limit=100') {
        return {
          protocolVersion: 1,
          hasMore: false,
          threads: [
            { clientThreadId: 'room-a', localConversationId: 'lc-a', title: 'A', updatedAt: 1000, createdAt: 1000 },
            { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000, createdAt: 2000 },
          ],
        };
      }
      if (url.includes('clientThreadId=room-a&')) {
        detailStarted.resolve();
        await detailGate.promise;
        return {
          protocolVersion: 1,
          hasMore: false,
          thread: { clientThreadId: 'room-a', localConversationId: 'lc-a', title: 'A', updatedAt: 1000 },
          events: [],
          messages: [{ id: 'm-a1', localMessageId: 'lm-a1', role: 'assistant', content: 'old a', status: 'complete', createdAt: 1000 }],
          runs: [],
        };
      }
      if (url.includes('clientThreadId=room-b&')) {
        return {
          protocolVersion: 1,
          hasMore: false,
          thread: { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000 },
          events: [],
          messages: [{ id: 'm-b1', localMessageId: 'lm-b1', role: 'assistant', content: 'hi b', status: 'complete', createdAt: 2000 }],
          runs: [],
        };
      }
      throw new Error(`unexpected url: ${url}`);
    },
  });

  const loadPromise = h.api.loadLocalHistory();
  await detailStarted.promise;

  // User deletes room-a while its detail fetch is still in flight
  h.api.deleteThread('room-a', { confirmed: true });
  assert.equal(h.state.codex.threads.some((t) => t.id === 'room-a'), false);

  detailGate.resolve();
  assert.equal(await loadPromise, true);
  assert.equal(h.state.codex.threads.some((t) => t.id === 'room-a'), false, 'late detail response must not resurrect deleted room-a');
  assert.equal(h.state.codex.threads.find((t) => t.id === 'room-b').messages.length, 1, 'room-b still hydrates cleanly');
});

test('detail 404 for an explicitly deleted room does not abort bulk hydration of remaining rooms', async () => {
  const detailStarted = Promise.withResolvers();
  const detailGate = Promise.withResolvers();

  const h = makeDeleteRestoreHarness({
    threads: [
      { id: 'room-a', type: 'dm', title: 'A', updatedAt: 1000, localConversationId: 'lc-a', messages: [] },
      { id: 'room-b', type: 'dm', title: 'B', updatedAt: 2000, localConversationId: 'lc-b', messages: [] },
    ],
    fetchJson: async (url) => {
      if (url === '/chat/history/threads?limit=100') {
        return {
          protocolVersion: 1,
          hasMore: false,
          threads: [
            { clientThreadId: 'room-a', localConversationId: 'lc-a', title: 'A', updatedAt: 1000, createdAt: 1000 },
            { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000, createdAt: 2000 },
          ],
        };
      }
      if (url.includes('clientThreadId=room-a&')) {
        detailStarted.resolve();
        await detailGate.promise;
        throw Object.assign(new Error('not found'), { status: 404 });
      }
      if (url.includes('clientThreadId=room-b&')) {
        return {
          protocolVersion: 1,
          hasMore: false,
          thread: { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000 },
          events: [],
          messages: [{ id: 'm-b1', localMessageId: 'lm-b1', role: 'assistant', content: 'survived', status: 'complete', createdAt: 2000 }],
          runs: [],
        };
      }
      throw new Error(`unexpected url: ${url}`);
    },
  });

  const loadPromise = h.api.loadLocalHistory();
  await detailStarted.promise;

  // User deletes room-a and bridge removes it, causing room-a detail to return 404
  h.api.deleteThread('room-a', { confirmed: true });
  detailGate.resolve();

  assert.equal(await loadPromise, true, '404 for an explicitly deleted room must not fail the entire bulk restore');
  assert.equal(h.state.codex.localHistoryStatus, 'ready');
  assert.equal(h.state.codex.threads.find((t) => t.id === 'room-b').messages.length, 1, 'remaining room-b must still be hydrated');
});

test('deleting a room prevents legacyHistoryRecords from re-importing it on a subsequent loadLocalHistory', async () => {
  let roomAOnServer = true;
  let importCalls = 0;

  const legacyRecord = {
    clientThreadId: 'room-a',
    importId: 'imp-a',
    threadSnapshot: {
      id: 'room-a',
      title: 'A',
      messages: [{ id: 'old-u1', role: 'user', content: 'legacy text' }],
    },
  };

  const h = makeDeleteRestoreHarness({
    threads: [
      { id: 'room-a', type: 'dm', title: 'A', updatedAt: 1000, localConversationId: 'lc-a', messages: [] },
      { id: 'room-b', type: 'dm', title: 'B', updatedAt: 2000, localConversationId: 'lc-b', messages: [] },
    ],
    legacyRecords: [legacyRecord],
    fetchJson: async (url) => {
      if (url === '/chat/history/threads?limit=100') {
        const list = [
          { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000, createdAt: 2000 },
        ];
        if (roomAOnServer) list.unshift({ clientThreadId: 'room-a', localConversationId: 'lc-a', title: 'A', updatedAt: 1000, createdAt: 1000 });
        return { protocolVersion: 1, hasMore: false, threads: list };
      }
      if (url === '/chat/history/import') {
        importCalls++;
        roomAOnServer = true;
        return { imported: true, alreadyImported: false, clientThreadId: 'room-a', localConversationId: 'lc-a-new' };
      }
      if (url.includes('clientThreadId=room-a&')) {
        return { protocolVersion: 1, hasMore: false, thread: { clientThreadId: 'room-a', localConversationId: 'lc-a', title: 'A', updatedAt: 1000 }, events: [], messages: [], runs: [] };
      }
      if (url.includes('clientThreadId=room-b&')) {
        return { protocolVersion: 1, hasMore: false, thread: { clientThreadId: 'room-b', localConversationId: 'lc-b', title: 'B', updatedAt: 2000 }, events: [], messages: [], runs: [] };
      }
      throw new Error(`unexpected url: ${url}`);
    },
  });

  // First load sees room-a already on server, so legacyRecord is skipped (not added to confirmedLegacyImports)
  assert.equal(await h.api.loadLocalHistory(), true);
  assert.equal(importCalls, 0);

  // User deletes room-a and server removes it
  h.api.deleteThread('room-a', { confirmed: true });
  roomAOnServer = false;

  // Next load (e.g. SSE ready reconnect) must NOT re-import deleted room-a from legacyHistoryRecords
  assert.equal(await h.api.loadLocalHistory(), true);
  assert.equal(importCalls, 0, 'deleted room must never be re-imported from legacyHistoryRecords');
  assert.equal(h.state.codex.threads.some((t) => t.id === 'room-a'), false);
});
