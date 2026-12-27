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

function makeMoveHarness(refreshLocalHistoryForThread) {
  const selectSrc = extractRange('      selectThread(threadId, options = {}) {', '      detachBoardThread() {');
  const createSrc = extractRange("      createThread(type = 'dm', options = {}) {", '      setThreadMemberRole(');
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const moveSrc = extractRange('      async moveMessagesToBoardThread(', '      // \'원래 대화 보기\'');
  const notices = [];
  let emitCount = 0;
  let shareHandler = async () => ({ accepted: true, shareId: 'sh-1' });

  const state = {
    boardRoomSelectionRevision: 0,
    boardSelectionRevision: 0,
    boards: { activeProjectionId: 'proj-1', projections: {} },
    codex: {
      threadNonce: 3,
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
          messages: [{ id: 'm1', role: 'assistant', content: 'hi', status: 'complete', createdAt: 1000 }],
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
  const fetchJson = async (url, opts) => shareHandler(url, opts);

  const bridge = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'getCodexThreadById',
    'getActiveCodexThread', 'observeMemoReadWatch', 'emit', 'boardNotice', 'boardDoneNotice',
    'refreshLocalHistoryForThread', 'fetchJson', 'ThreadRouting', 'SELF_MEMBER',
    `const getCodexThreadDraft = () => '';
    const syncBoardMembers = () => {};
    const createCodexThread = (type, title) => ({ type, title, id: 'grp-new', messages: [] });
    ${helperSrc}
    return {
      refreshRoomProjectDefault() {},
      ${selectSrc}
      ${createSrc}
      ${moveSrc}
    };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    getActiveCodexThread, observeMemoReadWatch, emit, boardNotice, boardDoneNotice,
    refreshLocalHistoryForThread, fetchJson, ThreadRouting, '나',
  );

  return {
    state,
    bridge,
    notices,
    getEmitCount: () => emitCount,
    setShareHandler: (fn) => { shareHandler = fn; },
  };
}
// The selected message exists on screen but lacks its store ID until the refresh returns.
for (const action of ['list', 'room', 'menu', 'unchanged']) {
  test(`create after delayed message lookup: ${action}`, async () => {
    const gate = Promise.withResolvers();
    let refreshing = false;
    const h = makeMoveHarness(async (thread) => {
      refreshing = true;
      await gate.promise;
      thread.messages[0].localMessageId = 'lm-1';
      return true;
    });
    const calls = [];
    h.setShareHandler(async (url, opts) => {
      calls.push([url, JSON.parse(opts.body)]);
      return { accepted: true, shareId: 'sh-1' };
    });
    const c = h.state.codex;
    const task = h.bridge.moveMessagesToBoardThread('dm-1', ['m1'], { create: true });
    assert.equal(refreshing, true);
    assert.equal(c.boardMove.busy, true);
    assert.equal(c.threads.length, 3);
    const nextMenu = { threadId: 'dm-1', ids: ['m1'], busy: false };
    if (action === 'list') c.hudView = 'list';
    if (action === 'room') h.bridge.selectThread('dm-other', { openConversation: true });
    if (action === 'menu') c.boardMove = nextMenu;
    const before = [c.activeThreadId, c.hudView, c.threads.map(t => t.id)];
    const selection = c.messageSelect;
    const emits = h.getEmitCount();
    gate.resolve();
    const accepted = await task;
    assert.ok(h.getEmitCount() > emits);
    if (action === 'unchanged') {
      assert.equal(accepted, true);
      assert.equal(c.threads.length, 4);
      assert.equal(c.activeThreadId, 'grp-new');
      assert.equal(c.hudView, 'conversation');
      assert.equal(c.boardMove, null);
      assert.equal(c.messageSelect, null);
      assert.equal(calls.length, 1);
      assert.equal(calls[0][0], '/chat/share');
      assert.deepEqual(calls[0][1].localMessageIds, ['lm-1']);
      return;
    }
    assert.deepEqual([c.activeThreadId, c.hudView, c.threads.map(t => t.id)], before);
    assert.equal(accepted, false);
    assert.equal(c.boardMove, action === 'menu' ? nextMenu : null);
    assert.equal(c.messageSelect, selection);
    assert.deepEqual(calls, []);
  });
}
