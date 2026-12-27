import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

test('hasConversation treats a board thread with sharedIn copies (and zero ordinary messages) as non-empty so shared blocks render immediately', () => {
  const line = surfaceSrc.match(/const hasConversation = [^\n]+;/)?.[0];
  assert.ok(line, 'hasConversation declaration must exist');
  const evalHasConversation = new Function('activeThread', `${line}\nreturn hasConversation;`);

  const emptyGroupWithShare = {
    id: 'group-new-1',
    type: 'group',
    messages: [],
    routing: {
      sharedIn: [{ shareId: 'share-1', fromThreadId: 'dm-1', messages: [{ id: 'm1', role: 'assistant', content: '공유된 답변' }] }],
    },
  };
  assert.equal(
    evalHasConversation(emptyGroupWithShare),
    true,
    'newly created board thread with routing.sharedIn must enter conversation rendering branch instead of empty state',
  );

  const trulyEmptyGroup = { id: 'group-empty', type: 'group', messages: [], routing: { sharedIn: [] } };
  assert.equal(evalHasConversation(trulyEmptyGroup), false, 'group with neither messages nor sharedIn stays empty');
});

test('late moveMessagesToBoardThread response does not hijack active room or clear unrelated selection after user moved away', async () => {
  const start = surfaceSrc.indexOf('      async moveMessagesToBoardThread(');
  const end = surfaceSrc.indexOf("      // '원래 대화 보기'", start);
  assert.ok(start >= 0 && end > start, 'moveMessagesToBoardThread must exist');
  const methodSrc = surfaceSrc.slice(start, end);

  let resolvePost;
  const notices = [];
  const selectedThreads = [];
  const dmFrom = {
    id: 'dm-1',
    type: 'dm',
    title: 'DM A',
    clientBindingId: 'dm-1',
    messages: [{ id: 'm1', localMessageId: 'lm-1', role: 'assistant', content: '공유할 내용', status: 'complete' }],
    routing: {},
  };
  const groupTarget = { id: 'group-1', type: 'group', title: '보드 스레드 B', clientBindingId: 'group-1', messages: [], routing: {} };
  const otherRoom = { id: 'dm-2', type: 'dm', title: '다른 대화방 C', clientBindingId: 'dm-2', messages: [], routing: {} };

  const state = {
    codex: {
      activeThreadId: 'dm-1',
      threads: [dmFrom, groupTarget, otherRoom],
      boardMove: { threadId: 'dm-1', ids: ['m1'], busy: false, error: null },
      messageSelect: { threadId: 'dm-1', ids: ['m1'] },
    },
    boards: { projections: {} },
  };
  const api = new Function(
    'state', 'getCodexThreadById', 'getActiveCodexThread', 'emit', 'boardNotice', 'boardDoneNotice',
    'ThreadRouting', 'refreshLocalHistoryForThread', 'fetchJson', 'updateThreadById',
    'ChatState', 'BoardThread', 'activeBoardIdNow', 'bindBoardToThread',
    `return { ${methodSrc} selectThread(id, opts) { state.codex.activeThreadId = id; selectedThreads.push({ id, opts }); }, createThread() {} };`,
  )(
    state,
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    (codex) => codex.threads.find(t => t.id === codex.activeThreadId) || null,
    () => {},
    msg => notices.push(msg),
    msg => notices.push(msg),
    ThreadRouting,
    async () => {},
    () => new Promise(resolve => { resolvePost = resolve; }),
    (id, fn) => { state.codex.threads = state.codex.threads.map(t => (t.id === id ? fn(t) : t)); },
    {},
    {},
    () => null,
    async () => {},
  );
  // Patch selectedThreads capture into api via closure
  const origSelect = api.selectThread;
  api.selectThread = (id, opts) => { state.codex.activeThreadId = id; selectedThreads.push({ id, opts }); };

  const pending = api.moveMessagesToBoardThread('dm-1', ['m1'], { toThreadId: 'group-1' });
  await new Promise(r => setTimeout(r, 0));

  // While POST /chat/share is in flight, user closes boardMove, switches to dm-2, and starts selecting in dm-2.
  state.codex.boardMove = null;
  state.codex.activeThreadId = 'dm-2';
  state.codex.messageSelect = { threadId: 'dm-2', ids: ['m-other'] };

  resolvePost({
    accepted: true,
    shareId: 'share-late-1',
    fromClientThreadId: 'dm-1',
    toClientThreadId: 'group-1',
    localMessageIds: ['lm-1'],
  });
  const ok = await pending;
  assert.equal(ok, true);
  assert.equal(
    state.codex.activeThreadId,
    'dm-2',
    'late share success must NOT hijack activeThreadId away from the room user navigated to',
  );
  assert.deepEqual(
    state.codex.messageSelect,
    { threadId: 'dm-2', ids: ['m-other'] },
    'late share success must NOT wipe messageSelect belonging to another room',
  );
  assert.equal(selectedThreads.length, 0, 'selectThread must not be called when user already moved away');
  assert.equal(
    state.codex.threads.find(t => t.id === 'group-1').routing.sharedIn.length,
    1,
    'target thread routing.sharedIn must still be updated with the completed share',
  );
});
