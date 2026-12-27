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

test('moveMessagesToBoardThread does not force-open target conversation after user returns to list view', async () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const moveSrc = extractRange('      async moveMessagesToBoardThread(', '      // \'원래 대화 보기\'');
  const gate = Promise.withResolvers();
  const selectedCalls = [];
  let emitCount = 0;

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
        { id: 'grp-1', type: 'group', title: 'Group 1', updatedAt: 2000, routing: {}, messages: [] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const getActiveCodexThread = (codex) => getCodexThreadById(codex, codex.activeThreadId);
  const observeMemoReadWatch = () => {};
  const emit = () => { emitCount++; };
  const boardNotice = () => {};
  const boardDoneNotice = boardNotice;
  const refreshLocalHistoryForThread = async () => true;
  const fetchJson = async () => {
    await gate.promise;
    return { accepted: true, shareId: 'sh-list' };
  };

  const bridge = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'getCodexThreadById',
    'getActiveCodexThread', 'observeMemoReadWatch', 'emit', 'boardNotice', 'boardDoneNotice',
    'refreshLocalHistoryForThread', 'fetchJson', 'ThreadRouting', 'SELF_MEMBER', 'selectedCalls',
    `${helperSrc}
     return {
       selectThread(id, opts) {
         selectedCalls.push([id, opts]);
         if (opts?.openConversation !== false) state.codex.hudView = 'conversation';
         setActiveThread(id, { markRead: opts?.openConversation !== false });
         emit();
       },
       ${moveSrc}
     };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    getActiveCodexThread, observeMemoReadWatch, emit, boardNotice, boardDoneNotice,
    refreshLocalHistoryForThread, fetchJson, ThreadRouting, '나', selectedCalls,
  );

  const pending = bridge.moveMessagesToBoardThread('dm-1', ['m1'], { toThreadId: 'grp-1' });
  await Promise.resolve();
  const emitsAfterBusy = emitCount;

  // User navigates back to the thread list (activeThreadId and revisions stay unchanged)
  state.codex.hudView = 'list';
  gate.resolve();
  assert.equal(await pending, true);

  assert.equal(state.codex.hudView, 'list', 'late share must not yank user out of list view');
  assert.equal(selectedCalls.length, 0, 'selectThread must not be called when user moved to list view');
  assert.ok(emitCount > emitsAfterBusy, 'routing update must still emit');
});
