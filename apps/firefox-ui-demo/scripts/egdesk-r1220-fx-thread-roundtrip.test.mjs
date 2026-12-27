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

function makeMoveHarness(refreshLocalHistoryForThread, bindBoardToThread) {
  const normalizeSrc = extractRange('  function normalizeHudView(view)', '  function codexRoleLabel(');
  const homeSrc = extractRange('      setHudView(view) {', '      toggleThreadMenu(');
  const openSrc = extractRange('      openBoardMove(threadId, ids, anchorEl = null) {', '      // Round k (L77, flag EGDESK_BOARD_THREAD_BIND): the Board chip');
  const closeSrc = extractRange('      closeBoardMove() {', '      // The copies go through POST');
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
      boardThreadBindUi: true,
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
    'ChatState', 'BoardThread', 'bindBoardToThread',
    'refreshLocalHistoryForThread', 'fetchJson', 'ThreadRouting', 'SELF_MEMBER',
    `${normalizeSrc}
    const activeBoardIdNow = () => 'board-1';
    const getCodexThreadDraft = () => '';
    const syncBoardMembers = () => {};
    const createCodexThread = (type, title) => ({ type, title, id: 'grp-new', messages: [] });
    ${helperSrc}
    return {
      refreshRoomProjectDefault() {},
      ${homeSrc}
      ${openSrc}
      ${closeSrc}
      ${selectSrc}
      ${createSrc}
      ${moveSrc}
    };`,
  )(
    state, memoReadWatches, findThreadIndexById, getCodexThreadById,
    getActiveCodexThread, observeMemoReadWatch, emit, boardNotice, boardDoneNotice,
    ChatState, BoardThread, bindBoardToThread,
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

// Run the actual navigation, creation and move methods. Only store lookup,
// board persistence, the share transport and unrelated UI effects are stubbed.
async function checkMove(phase, action) {
  const gate = Promise.withResolvers();
  const steps = [];
  const bindings = [];
  const shares = [];
  const h = makeMoveHarness(async thread => {
    steps.push('lookup');
    await gate.promise;
    thread.messages[0].localMessageId = 'lm-1';
    return true;
  }, async (threadId, boardId) => {
    steps.push('bind');
    bindings.push([threadId, boardId]);
    if (phase === 'bind') await gate.promise;
    return true;
  });
  h.setShareHandler(async (url, opts) => {
    steps.push('sent');
    shares.push([url, opts.method, JSON.parse(opts.body).localMessageIds]);
    if (phase === 'sent') await gate.promise;
    return { accepted: true, shareId: 'sh-1' };
  });
  const c = h.state.codex;
  const bridge = h.bridge;
  if (phase !== 'lookup') c.threads[0].messages[0].localMessageId = 'lm-1';
  const originalSelection = c.messageSelect;
  const task = bridge.moveMessagesToBoardThread('dm-1', ['m1'], { create: true });
  // The share call can follow an already resolved board write by one microtask.
  for (let i = 0; i < 10 && steps.at(-1) !== phase; i++) await Promise.resolve();
  assert.deepEqual(steps, phase === 'sent' ? ['bind', 'sent'] : [phase], action);
  assert.equal(c.threads.length, phase === 'lookup' ? 3 : 4, action);
  assert.equal(c.boardMove.busy, true, action);
  const pendingOwner = c.boardMove;
  if (action === 'list' || action === 'list-return') bridge.setHudView('list');
  if (action === 'home' || action === 'home-return') bridge.openHudHome();
  if (action.endsWith('-return')) {
    assert.equal(c.hudView, 'list');
    bridge.selectThread('dm-1', { openConversation: true });
    assert.deepEqual([c.activeThreadId, c.hudView], ['dm-1', 'conversation']);
  }
  if (action === 'same') bridge.selectThread('dm-1', { openConversation: true });
  if (action === 'room') bridge.selectThread('dm-other', { openConversation: true });
  if (action === 'menu') bridge.openBoardMove('dm-1', ['m1']);
  if (action === 'close') bridge.closeBoardMove();
  const replacement = action === 'menu' ? c.boardMove : null;
  if (action === 'menu') {
    assert.notEqual(replacement, pendingOwner);
    assert.equal(replacement.busy, false);
  }
  const before = [c.activeThreadId, c.hudView];
  const emits = h.getEmitCount();
  gate.resolve();
  const accepted = await task;
  const unchanged = action === 'hold' || action === 'same';
  // Once created, a share still finishes, but it cannot navigate a new screen.
  const shouldSend = unchanged || phase !== 'lookup';
  assert.equal(accepted, shouldSend, action);
  assert.equal(c.threads.length, shouldSend ? 4 : 3, action);
  assert.deepEqual(bindings, shouldSend ? [['grp-new', 'board-1']] : [], action);
  assert.deepEqual(shares, shouldSend ? [['/chat/share', 'POST', ['lm-1']]] : [], action);
  assert.deepEqual([c.activeThreadId, c.hudView], unchanged ? ['grp-new', 'conversation'] : before, action);
  assert.equal(c.boardMove, replacement, action);
  assert.equal(c.messageSelect, !shouldSend || replacement ? originalSelection : null, action);
  assert.deepEqual(c.threads.find(t => t.id === 'dm-1').messages.map(m => [m.id, m.content]), [['m1', 'hi']], action);
  assert.equal(h.notices.length, shouldSend ? 1 : 0, action);
  assert.ok(h.getEmitCount() > emits, action);
}

// Each test includes controls and one independent return-to-the-same-DM regression.
for (const phase of ['lookup', 'bind', 'sent']) {
  test(`board share during ${phase}: setHudView list round trip loses navigation ownership`, async () => {
    for (const action of ['hold', 'list', 'room', 'menu', 'list-return']) await checkMove(phase, action);
  });
  test(`board share during ${phase}: openHudHome round trip loses navigation ownership`, async () => {
    for (const action of ['same', 'home', 'close', 'home-return']) await checkMove(phase, action);
  });
}
