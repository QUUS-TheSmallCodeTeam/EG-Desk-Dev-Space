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

test('force:true overlapping an in-flight loadLocalHistory runs one coalesced follow-up scan to pick up new rooms', async () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const historySrc = extractRange('    async function listLocalHistoryThreads() {', '    const scheduleReconnect = () => {');

  const firstDetailStarted = Promise.withResolvers();
  const firstDetailGate = Promise.withResolvers();
  let listCalls = 0;
  let hasRoomNew = false;

  const state = {
    codex: {
      localHistoryBootReady: true,
      localHistoryStatus: 'idle',
      localHistoryError: null,
      legacyChatBackupKey: null,
      legacyChatBackupRequired: false,
      liveRevision: 1,
      authStatus: { isLoggedIn: true },
      threads: [],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const observeMemoReadWatch = () => {};
  const emit = () => {};
  const fetchJson = async (url) => {
    if (url === '/chat/history/threads?limit=100') {
      listCalls++;
      const list = [{ clientThreadId: 'room-1', localConversationId: 'lc-1', title: 'R1', updatedAt: 1000, createdAt: 1000 }];
      if (hasRoomNew) list.push({ clientThreadId: 'room-new', localConversationId: 'lc-new', title: 'New', updatedAt: 2000, createdAt: 2000 });
      return { protocolVersion: 1, hasMore: false, threads: list };
    }
    if (url.includes('clientThreadId=room-1&')) {
      if (listCalls === 1) {
        firstDetailStarted.resolve();
        await firstDetailGate.promise;
      }
      return { protocolVersion: 1, hasMore: false, thread: { clientThreadId: 'room-1', localConversationId: 'lc-1', title: 'R1', updatedAt: 1000 }, events: [], messages: [], runs: [] };
    }
    if (url.includes('clientThreadId=room-new&')) {
      return {
        protocolVersion: 1,
        hasMore: false,
        thread: { clientThreadId: 'room-new', localConversationId: 'lc-new', title: 'New', updatedAt: 2000 },
        events: [],
        messages: [{ id: 'm-new', localMessageId: 'lm-new', role: 'assistant', content: 'imported', status: 'complete', createdAt: 2000 }],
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
    `let legacyHistoryRecords = [], localLoadPromise = null, lastLocalLoadAt = 0, localRetryTimer = null, localRetryBudget = 1, localAutoRetryEligible = false, bridgeDisposed = false;
     const confirmedLegacyImports = new Set();
     ${helperSrc}
     ${historySrc}
     return { loadLocalHistory };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    observeMemoReadWatch, emit, fetchJson, ChatState, BoardThread,
    ThreadRouting, '나', { profiles: [] }, null,
    () => 'nonce', (type, title) => ({ type, title, messages: [] }),
    { setTimeout: () => 0, clearTimeout: () => {} }, { warn() {} }, 'test',
  );

  // 1. Start initial load; pause after list snapshot (only room-1 visible)
  const firstLoad = api.loadLocalHistory();
  await firstDetailStarted.promise;

  // 2. New room appears on bridge; two callers request force:true while first load is in flight
  hasRoomNew = true;
  const nonForceJoin = api.loadLocalHistory();
  const force1 = api.loadLocalHistory([], { force: true });
  const force2 = api.loadLocalHistory([], { force: true });

  firstDetailGate.resolve();
  assert.equal(await firstLoad, true);
  assert.equal(await nonForceJoin, true);
  assert.equal(await force1, true);
  assert.equal(await force2, true);

  assert.equal(listCalls, 2, 'overlapping force calls coalesce into exactly one follow-up scan');
  const imported = state.codex.threads.find((t) => t.id === 'room-new');
  assert.ok(imported, 'follow-up scan must hydrate room-new');
  assert.equal(imported.messages.length, 1);
});
