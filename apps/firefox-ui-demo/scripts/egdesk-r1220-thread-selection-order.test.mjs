import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

test('selecting an older thread via setActiveThread/markThreadRead does not bump updatedAt or reorder recent threads', () => {
  const src = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const olderTs = 1700000100000;
  const newerTs = 1700000500000;
  const state = {
    codex: {
      activeThreadId: 't-new',
      conversationId: 'conv-new',
      detachedBoardThread: false,
      activityRoomGeneration: 0,
      threads: [
        { id: 't-new', title: 'Newer', updatedAt: newerTs, unreadCount: 0, conversationId: 'conv-new', messages: [{ role: 'user', content: 'hi', readBy: ['나'] }] },
        { id: 't-old', title: 'Older', updatedAt: olderTs, unreadCount: 2, conversationId: 'conv-old', messages: [{ role: 'user', content: 'old', readBy: ['나'] }] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const observeMemoReadWatch = () => {};

  const api = new Function(
    'state', 'memoReadWatches', 'findThreadIndexById', 'observeMemoReadWatch', 'SELF_MEMBER',
    `${src}\nreturn { setActiveThread, markThreadRead, markUserMessagesReadBy, updateThreadById };`,
  )(state, memoReadWatches, findThreadIndexById, observeMemoReadWatch, '나');

  assert.equal(api.setActiveThread('t-old'), true);
  const oldAfter = state.codex.threads.find((t) => t.id === 't-old');
  assert.equal(oldAfter.unreadCount, 0, 'opening a thread clears unreadCount');
  assert.equal(oldAfter.updatedAt, olderTs, 'selecting an older thread must preserve its updatedAt');

  const recentOrder = state.codex.threads.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((t) => t.id);
  assert.deepEqual(recentOrder, ['t-new', 't-old'], 'recent order must remain unchanged after viewing t-old');

  // Direct updateThreadById outside preservation must still bump updatedAt
  const bumped = api.updateThreadById('t-old', (cur) => ({ ...cur, pinned: true }));
  assert.ok(bumped.updatedAt > newerTs, 'explicit non-preserved updateThreadById still bumps updatedAt');
});

test('non-live syncProtocolRun and refreshConversation preserve updatedAt while live syncProtocolRun bumps updatedAt', async () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const syncSrc = extractRange('    function syncProtocolRun(', '    async function requireClaudeContext(');
  const refreshSrc = extractRange('    async function refreshConversation(', '    const syncPristineDefaultRoomTitle =');

  const olderTs = 1700000100000;
  const state = {
    codex: {
      activeThreadId: 't-old',
      conversationId: 'conv-old',
      liveRevision: 1,
      authStatus: { isLoggedIn: true },
      threads: [
        {
          id: 't-old',
          title: 'Older',
          updatedAt: olderTs,
          unreadCount: 0,
          conversationId: 'conv-old',
          messages: [{ id: 'u1', role: 'user', content: 'hello', readBy: ['나'] }],
        },
      ],
    },
  };
  const memoReadWatches = new Map();
  const refreshing = new Map();
  const protocol = {};
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const observeMemoReadWatch = () => {};
  const bindMessageToThread = () => {};
  const attachMemoRepliesFromRun = () => {};
  const emit = () => {};
  const watchMemoRead = () => ({ current: () => true, release: () => {} });
  const epochScope = { begin: () => ({ signal: { aborted: false } }), valid: () => true, finish: () => {} };
  const ChatState = {
    clientThreadBinding: (t) => t?.id || null,
    nativeBindingHeld: () => false,
    observePersistentBinding: () => true,
    nativeBindingForRun: () => ({}),
    canResumeNativeThread: () => true,
    chatThreadReadiness: () => ({ ready: true }),
    chatThreadEngineId: () => 'codex',
    chatThreadEngineProfileId: () => null,
    projectRunMessages: (msgs) => msgs,
    mergeLocalChatMessages: (msgs) => msgs,
    mergeChatSnapshot: () => [{
      runId: 'run-hist',
      conversationId: 'conv-old',
      localThreadId: 't-old',
      authorName: 'Codex',
      messages: [],
    }],
    settleReconciledRequests: () => false,
    bridgeErrorDisplayText: (e) => e.message,
  };
  const fetchJson = async () => ({ conversationId: 'conv-old' });

  const api = new Function(
    'state', 'memoReadWatches', 'refreshing', 'protocol',
    'findThreadIndexById', 'getCodexThreadById', 'observeMemoReadWatch',
    'bindMessageToThread', 'attachMemoRepliesFromRun', 'emit', 'watchMemoRead',
    'epochScope', 'ChatState', 'fetchJson', 'SELF_MEMBER',
    `${helperSrc}\n${syncSrc}\n${refreshSrc}\nreturn { syncProtocolRun, refreshConversation };`,
  )(
    state, memoReadWatches, refreshing, protocol,
    findThreadIndexById, getCodexThreadById, observeMemoReadWatch,
    bindMessageToThread, attachMemoRepliesFromRun, emit, watchMemoRead,
    epochScope, ChatState, fetchJson, '나',
  );

  await api.refreshConversation(state.codex.threads[0], true);
  assert.equal(state.codex.threads[0].updatedAt, olderTs, 'refreshConversation + non-live syncProtocolRun + markUserMessagesReadBy must preserve updatedAt');
  assert.equal(state.codex.threads[0].resuming, false);

  // Live event MUST bump updatedAt
  api.syncProtocolRun({
    runId: 'run-live',
    conversationId: 'conv-old',
    localThreadId: 't-old',
    authorName: 'Codex',
    messages: [],
  }, { liveEvent: true });
  assert.ok(state.codex.threads[0].updatedAt > olderTs + 1000, 'live syncProtocolRun must still bump updatedAt');
});

test('syncBoardMembers and refreshRoomProjectDefault preserve updatedAt on read-only metadata sync', async () => {
  const helperSrc = extractRange('    const markUserMessagesReadBy =', '    const appendMessageToThread =');
  const syncMembersSrc = extractRange('    async function syncBoardMembers(', '    // CHAT-10: a /chat/board/send answer.');
  const refreshProjectSrc = extractRange('      async refreshRoomProjectDefault(', '      invalidateRoomProjectDefaults(');

  const olderTs = 1700000100000;
  const state = {
    codex: {
      activeThreadId: 't-group',
      boardThreadBindUi: true,
      boardDeliverySupported: true,
      threads: [
        { id: 't-group', type: 'group', title: 'Board', updatedAt: olderTs, boundBoardId: null, participants: ['나'], messages: [] },
      ],
    },
  };
  const memoReadWatches = new Map();
  const boardMembersChecked = new Set();
  const boardMembersUnsaved = new Set();
  const boardBindUnsaved = new Set();
  const boardRoomWrites = new Map();
  const findThreadIndexById = (id) => state.codex.threads.findIndex((t) => t.id === id);
  const getCodexThreadById = (codex, id) => codex.threads.find((t) => t.id === id) || null;
  const observeMemoReadWatch = () => {};
  const emit = () => {};
  const buildThreadSubtitle = () => 'sub';
  const boardWritesFor = (id) => {
    let w = boardRoomWrites.get(id);
    if (!w) { w = { binding: null, members: null }; boardRoomWrites.set(id, w); }
    return w;
  };
  const ChatState = { localClientThreadId: (t) => t?.id || null };
  const BoardThread = {
    BOARD_MEMBERS_PATH: '/chat/board/members',
    isBoardRoom: (t) => t?.type === 'group',
    boardIdFromAnswer: () => 'board-1',
    boardMembersSync: () => ({ restore: { participants: ['나', 'Agent'] } }),
  };
  const fetchJson = async () => ({ boardId: 'board-1', members: ['Agent'] });

  const api = new Function(
    'state', 'memoReadWatches', 'boardMembersChecked', 'boardMembersUnsaved',
    'boardBindUnsaved', 'boardRoomWrites', 'boardWritesFor',
    'findThreadIndexById', 'getCodexThreadById', 'observeMemoReadWatch',
    'emit', 'buildThreadSubtitle', 'ChatState', 'BoardThread', 'fetchJson',
    'SELF_MEMBER', 'CHAT_ROOM_PROJECT_UNAVAILABLE',
    'chatRoomProjectState', 'chatRoomProjectTargetsMatch', 'chatRequestProjectSelection',
    `${helperSrc}\n${syncMembersSrc}\nconst bridgeObj = {\ncreateProjectScope: () => ({ current: () => true, finish: () => {} }),\nreadRoomProjectDefault: async () => ({ status: 'connected', path: '/b' }),\n${refreshProjectSrc}\n};\nreturn { syncBoardMembers, refreshRoomProjectDefault: (...a) => bridgeObj.refreshRoomProjectDefault(...a) };`,
  )(
    state, memoReadWatches, boardMembersChecked, boardMembersUnsaved,
    boardBindUnsaved, boardRoomWrites, boardWritesFor,
    findThreadIndexById, getCodexThreadById, observeMemoReadWatch,
    emit, buildThreadSubtitle, ChatState, BoardThread, fetchJson,
    '나', 'unavailable',
    () => ({ value: { status: 'connected', path: '/a' } }),
    () => false,
    () => ({ target: null }),
  );

  await api.syncBoardMembers('t-group');
  assert.equal(state.codex.threads[0].boundBoardId, 'board-1');
  assert.equal(state.codex.threads[0].updatedAt, olderTs, 'syncBoardMembers must preserve updatedAt');

  await api.refreshRoomProjectDefault('t-group');
  assert.ok(state.codex.threads[0].sendError, 'sendError is populated when default project changes');
  assert.equal(state.codex.threads[0].updatedAt, olderTs, 'refreshRoomProjectDefault must preserve updatedAt');
});
