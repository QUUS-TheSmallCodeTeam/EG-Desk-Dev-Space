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
const summary = (id, gen, ts = 1000) => ({
  clientThreadId: id, localConversationId: gen, title: id, createdAt: ts, updatedAt: ts,
});
const page = (thread) => ({
  protocolVersion: 1, hasMore: false, thread, events: [], messages: [], runs: [],
});

// A detail request is keyed by clientThreadId. After deletion it can legitimately
// return a different generation than the one in the already-fetched list.
for (const mode of ['hydrated', 'unhydrated', 'unchanged', 'unexpected replacement', 'unrelated 404']) {
  test(`history detail race: ${mode}`, async () => {
    const gate = Promise.withResolvers();
    const first = summary('a', 'la');
    const next = summary('c', 'lc');
    const deleting = mode === 'hydrated' || mode === 'unhydrated';
    const requests = [];
    const h = makeHarness({
      threads: [
        { id: 'a', type: 'dm', title: 'a', messages: [], updatedAt: 1000,
          localConversationId: mode === 'unhydrated' ? null : 'la' },
        { id: 'b', type: 'dm', title: 'b', messages: [], updatedAt: 1000, localConversationId: 'lb' },
      ],
      fetchJson: async url => {
        if (url === '/chat/history/threads?limit=100') {
          return { protocolVersion: 1, hasMore: false, threads: [first, next] };
        }
        if (url.includes('clientThreadId=a&')) {
          requests.push('a');
          await gate.promise;
          if (mode === 'unrelated 404') throw Object.assign(new Error('missing'), { status: 404 });
          return page(mode === 'unchanged' ? first : summary('a', 'new', Date.now() + 10000));
        }
        if (url.includes('clientThreadId=c&')) { requests.push('c'); return page(next); }
        throw new Error('unexpected history request');
      },
    });
    const task = h.api.loadLocalHistory();
    // No timers: the initial list is resolved immediately, the first detail stays suspended.
    for (let i = 0; i < 10 && !requests.length; i++) await Promise.resolve();
    assert.deepEqual(requests, ['a']);
    if (deleting) {
      h.api.deleteThread('a');
      assert.equal(h.state.codex.threads.some(t => t.id === 'a'), false);
    }
    gate.resolve();
    const ok = await task;
    const c = h.state.codex;
    const expected = deleting || mode === 'unchanged';
    assert.equal(ok, expected);
    assert.equal(c.localHistoryStatus, expected ? 'ready' : 'error');
    assert.deepEqual(requests, expected ? ['a', 'c'] : ['a']);
    assert.equal(c.threads.find(t => t.id === 'a')?.localConversationId, deleting ? undefined : 'la');
    assert.equal(c.threads.find(t => t.id === 'c')?.localConversationId, expected ? 'lc' : undefined);
    assert.equal(c.threads.find(t => t.id === 'b')?.localConversationId, 'lb');
  });
}
