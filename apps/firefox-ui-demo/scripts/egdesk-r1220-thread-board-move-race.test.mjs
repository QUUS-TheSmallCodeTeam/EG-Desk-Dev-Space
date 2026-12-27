import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function makeMoveHarness() {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const moveSrc = extractRange('      async moveMessagesToBoardThread(', '      // \'원래 대화 보기\'');
  const notices = [];
  const selectedCalls = [];
  let emitCount = 0;
  let shareHandler = async () => ({ accepted: true, shareId: 'sh-1' });

  const state = {
    boardRoomSelectionRevision: 0,
    boardSelectionRevision: 0,
    boards: { activeProjectionId: 'proj-1', projections: {} },
    codex: {
      activeThreadId: 'dm-1',
      conversationId: null,
      detachedBoardThread: false,
      activityRoomGeneration: 0,
      hudView: 'conversation',
      boardMove: { threadId: 'dm-1', ids: ['m1'], busy: false, error: null },
      messageSelect: { threadId: 'dm-1', ids: ['m1'] },
      threads: [
        {
          id: 'dm-1',
          type: 'dm',
          title: 'DM',
          updatedAt: 1000,
          routing: {},
          messages: [{ id: 'm1', localMessageId: 'lm-1', role: 'assistant', content: 'hi', status: 'complete', createdAt: 1000 }],
        },
        {
          id: 'grp-1',
          type: 'group',
          title: 'Group 1',
          updatedAt: 2000,
          routing: {},
          messages: [],
        },
        {
          id: 'dm-other',
          type: 'dm',
          title: 'Other DM',
          updatedAt: 3000,
          routing: {},
          messages: [],
        },
      ],
    },
  };

  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const getActiveCodexThread = (codex) => getCodexThreadById(codex, codex.activeThreadId);
  const observeMemoReadWatch = () => {};
  const emit = () => { emitCount++; };
  const boardNotice = (msg) => { notices.push(msg); };
  const boardDoneNotice = boardNotice;
  const refreshLocalHistoryForThread = async () => true;
  const fetchJson = async (url, opts) => shareHandler(url, opts);

  const bridge = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'getCodexThreadById',
    'getActiveCodexThread', 'observeMemoReadWatch', 'emit', 'boardNotice', 'boardDoneNotice',
    'refreshLocalHistoryForThread', 'fetchJson', 'ThreadRouting', 'SELF_MEMBER',
    'selectedCalls',
    `${helperSrc}
    return {
      selectThread(id, opts) {
        selectedCalls.push([id, opts]);
        const prev = state.codex.activeThreadId;
        if (!setActiveThread(id, { markRead: opts?.openConversation !== false })) return;
        if (prev !== id) state.boardRoomSelectionRevision = (state.boardRoomSelectionRevision || 0) + 1;
        emit();
      },
      createThread(type, opts) {
        const created = { id: 'grp-new', type, title: 'New Group', updatedAt: 4000, routing: {}, messages: [] };
        state.codex.threads = [...state.codex.threads, created];
        state.codex.activeThreadId = created.id;
        emit();
      },
      ${moveSrc}
    };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    getActiveCodexThread, observeMemoReadWatch, emit, boardNotice, boardDoneNotice,
    refreshLocalHistoryForThread, fetchJson, ThreadRouting, '나',
    selectedCalls,
  );

  return {
    state,
    bridge,
    notices,
    selectedCalls,
    getEmitCount: () => emitCount,
    setShareHandler: (fn) => { shareHandler = fn; },
  };
}

test('moveMessagesToBoardThread emits when target thread is deleted before share response arrives', async () => {
  const h = makeMoveHarness();
  const gate = Promise.withResolvers();
  h.setShareHandler(async () => {
    await gate.promise;
    return { accepted: true, shareId: 'sh-del' };
  });

  const pending = h.bridge.moveMessagesToBoardThread('dm-1', ['m1'], { toThreadId: 'grp-1' });
  await Promise.resolve();
  const emitsAfterBusy = h.getEmitCount();

  // Delete target grp-1 before share response returns
  h.state.codex.threads = h.state.codex.threads.filter((t) => t.id !== 'grp-1');
  gate.resolve();
  assert.equal(await pending, true);

  assert.equal(h.state.codex.boardMove, null, 'busy menu is cleared');
  assert.ok(h.getEmitCount() > emitsAfterBusy, 'must emit even when target thread no longer exists');
});

test('late share response does not overwrite a newer boardMove menu or steal focus after room switch', async () => {
  const h = makeMoveHarness();
  const gate = Promise.withResolvers();
  h.setShareHandler(async () => {
    await gate.promise;
    return { accepted: true, shareId: 'sh-late' };
  });

  const pending = h.bridge.moveMessagesToBoardThread('dm-1', ['m1'], { toThreadId: 'grp-1' });
  await Promise.resolve();

  // User switches to dm-other and opens a fresh move menu on dm-1 (reusing selection)
  const freshMenu = { threadId: 'dm-1', ids: ['m1'], busy: false, error: null };
  h.state.codex.boardMove = freshMenu;
  h.bridge.selectThread('dm-other', { openConversation: true });
  const selectedBeforeResolve = h.selectedCalls.length;

  gate.resolve();
  assert.equal(await pending, true);

  assert.equal(h.state.codex.boardMove, freshMenu, 'newer boardMove menu must not be wiped');
  assert.ok(h.state.codex.messageSelect !== null, 'selection reused by newer menu must stay intact');
  assert.equal(h.state.codex.activeThreadId, 'dm-other', 'late share must not steal activeThreadId back to grp-1');
  assert.equal(h.selectedCalls.length, selectedBeforeResolve, 'must not call selectThread(grp-1) after user switched away');
});

test('late share failure does not attach error to a newer boardMove menu for the same thread', async () => {
  const h = makeMoveHarness();
  const gate = Promise.withResolvers();
  h.setShareHandler(async () => {
    await gate.promise;
    return { accepted: false, code: 'SHARE_FAILED' };
  });

  const pending = h.bridge.moveMessagesToBoardThread('dm-1', ['m1'], { toThreadId: 'grp-1' });
  await Promise.resolve();

  const freshMenu = { threadId: 'dm-1', ids: ['m1'], busy: false, error: null };
  h.state.codex.boardMove = freshMenu;

  gate.resolve();
  assert.equal(await pending, false);

  assert.equal(h.state.codex.boardMove, freshMenu, 'newer menu must remain untouched');
  assert.equal(freshMenu.error, null, 'old failure must not write error onto newer menu');
  assert.ok(h.notices.length >= 1, 'old failure surfaces through boardNotice instead');
});
