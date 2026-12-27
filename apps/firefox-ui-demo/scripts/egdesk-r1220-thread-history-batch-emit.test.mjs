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

test('single-room refreshLocalHistoryForThread still emits while bulk loadLocalHistory is in quiet batch mode', async () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const historySrc = extractRange('    async function listLocalHistoryThreads() {', '    const scheduleReconnect = () => {');

  const bulkRoomGate = Promise.withResolvers();
  const bulkStarted = Promise.withResolvers();
  let emitCount = 0;

  const state = {
    codex: {
      localHistoryBootReady: true,
      localHistoryStatus: 'idle',
      localHistoryError: null,
      legacyChatBackupKey: null,
      legacyChatBackupRequired: false,
      liveRevision: 1,
      authStatus: { isLoggedIn: true },
      threads: [
        { id: 'room-bulk', type: 'dm', title: 'Bulk', updatedAt: 1000, messages: [], localConversationId: 'lc-bulk' },
        { id: 'room-single', type: 'dm', title: 'Single', updatedAt: 2000, messages: [], localConversationId: 'lc-single' },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const observeMemoReadWatch = () => {};
  const emit = () => { emitCount++; };
  const fetchJson = async (url) => {
    if (url === '/chat/history/threads?limit=100') {
      return {
        protocolVersion: 1,
        hasMore: false,
        threads: [
          { clientThreadId: 'room-bulk', localConversationId: 'lc-bulk', title: 'Bulk', updatedAt: 1000, createdAt: 1000 },
        ],
      };
    }
    if (url.includes('clientThreadId=room-bulk&')) {
      bulkStarted.resolve();
      await bulkRoomGate.promise;
      return {
        protocolVersion: 1,
        hasMore: false,
        thread: { clientThreadId: 'room-bulk', localConversationId: 'lc-bulk', title: 'Bulk', updatedAt: 1000 },
        events: [],
        messages: [],
        runs: [],
      };
    }
    if (url.includes('clientThreadId=room-single&')) {
      return {
        protocolVersion: 1,
        hasMore: false,
        thread: { clientThreadId: 'room-single', localConversationId: 'lc-single', title: 'Single', updatedAt: 2000 },
        events: [],
        messages: [{ id: 'm-1', localMessageId: 'lm-1', role: 'assistant', content: 'saved', status: 'complete', createdAt: 2000 }],
        runs: [],
      };
    }
    throw new Error(`unexpected url: ${url}`);
  };

  const api = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'getCodexThreadById',
    'observeMemoReadWatch', 'emit', 'fetchJson', 'ChatState', 'BoardThread',
    'ThreadRouting', 'SELF_MEMBER', 'codexProfileCatalog', 'initialDefaultThreadId',
    'chatBindingNonce', 'createCodexThread', 'window', 'console', 'TAG',
    `let legacyHistoryRecords = [], localLoadPromise = null, lastLocalLoadAt = 0, localRetryTimer = null, localRetryBudget = 1, localAutoRetryEligible = false;
     const confirmedLegacyImports = new Set();
     ${helperSrc}
     ${historySrc}
     return { loadLocalHistory, refreshLocalHistoryForThread, getQuietDepth: () => historyQuietEmitDepth };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    observeMemoReadWatch, emit, fetchJson, ChatState, BoardThread,
    ThreadRouting, '나', { profiles: [] }, null,
    () => 'nonce', (type, title) => ({ type, title, messages: [] }),
    { setTimeout: () => 0, clearTimeout: () => {} }, { warn() {} }, 'test',
  );

  // Start bulk load and pause mid-hydration while historyQuietEmitDepth === 1
  const bulkPromise = api.loadLocalHistory();
  await bulkStarted.promise;
  assert.equal(api.getQuietDepth(), 1, 'bulk load is inside quiet batch scope');
  const emitsBeforeSingle = emitCount;

  // Concurrent single-room refresh completes while bulk load is still awaiting room-bulk
  const singleOk = await api.refreshLocalHistoryForThread(state.codex.threads[1]);
  assert.equal(singleOk, true);
  assert.ok(emitCount > emitsBeforeSingle, 'single-room refresh must emit immediately even while bulk load is quiet');

  // Finish bulk load and confirm quiet depth resets cleanly to 0
  bulkRoomGate.resolve();
  assert.equal(await bulkPromise, true);
  assert.equal(api.getQuietDepth(), 0, 'quiet depth returns to 0 after bulk load completes');
});
