import test from 'node:test';
import assert from 'node:assert/strict';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import { openChatStore } from '../helper/egdesk-chat-store.mjs';
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';
import { rm } from 'node:fs/promises';

const member = { profileId: 'checker', label: '검토 담당' };
const asked = (n, status = 'accepted') => ({ id: `q${n}`, localMessageId: `q${n}`, role: 'user', content: '견적 표를 봐 줘', status, requestId: `r${n}~0123456789abcdef`, localSeq: n, createdAt: n });
const outcome = (n, details) => ({ event: 'request.outcome', requestId: `r${n}~0123456789abcdef`, details });
const REFUSED = { accepted: false, dispatchStatus: 'rejected' }, STARTED = { accepted: true, dispatchStatus: 'confirmed' };
const restored = (messages, events) => BoardThread.foldBoardMemberAnswers({ id: 'room', type: 'group', messages: [] }, ChatState.settleRefusedQuestions(messages, events), member).map(row => row.requestId);

test('a question the engine refused does not come back into a board room as one that was sent', () => {
  assert.deepEqual(restored([asked(1), asked(2)], [outcome(1, { accepted: false, dispatchStatus: 'dispatching' }), outcome(1, REFUSED), outcome(2, STARTED)]), ['r2']);
  assert.deepEqual(restored([asked(1)], [outcome(1, { accepted: false, dispatchStatus: 'unknown' })]), ['r1'], 'one that may have gone is still shown');
  assert.deepEqual(restored([asked(1)], []), ['r1'], 'without an outcome nothing is hidden');
});

test('a refused question in a direct room comes back as not sent, whichever page says so', () => {
  const page = (messages, events) => ({ clientThreadId: 'room', localConversationId: 'local', threadSnapshot: { id: 'room' }, runs: [], messages, events });
  const read = (thread, messages, events) => ChatState.hydrateLocalChatThread(thread, page(messages, events), {});
  let room = read({ id: 'room', type: 'dm', localConversationId: 'local', messages: [] }, [asked(1)], []);
  assert.equal(room.messages[0].status, 'accepted');
  room = read(room, [], [outcome(1, REFUSED)]);
  assert.equal(room.messages[0].status, 'failed');
  room = read(room, [asked(1)], []);
  assert.equal(room.messages[0].status, 'failed', 'reading the row again does not turn it into a sent one');
  room = read(room, [], [outcome(1, STARTED)]);
  assert.equal(room.messages[0].status, 'accepted');
});

test('after a restart the called Agent still gets my earlier questions with the recent talk', () => {
  const rows = status => BoardThread.boardRecentMessages({ messages: [{ role: 'user', content: '질문', status }, { role: 'assistant', content: '답', status: 'complete', authorName: '검토 담당' }] }).map(row => row.text);
  assert.deepEqual(rows('accepted'), ['질문', '답']);
  for (const status of ['failed', 'submitting', 'unconfirmed']) assert.deepEqual(rows(status), ['답']);
});

test('a question refused while the engine opened its thread is saved as refused, a lost reply after dispatch is not', async t => {
  for (const [failing, status] of [['thread/start', 'rejected'], ['turn/start', 'unknown']]) {
    const dataDir = createPrivateQaTempDirectory('egdesk-refused-question-');
    const store = openChatStore({ dataDir, ownerScope: 'refused-question' });
    t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }); });
    const chat = new CodexChatRuntime({ store, getOwnerKey: () => 'fixture-owner', respond() {}, emit() {}, emitLegacy() {}, verifyFile: async () => null,
      request: async method => { if (method === failing) throw new Error('fixture engine stopped'); return { thread: { id: 'thread-1' }, cwd: '/work' }; } });
    chat.setConnection(true);
    await assert.rejects(chat.send({ message: '질문', requestId: 'r', clientThreadId: 'room', engineId: 'codex' }), { dispatchStatus: status });
    const saved = store.getRequest({ clientThreadId: 'room', requestId: 'r' }).outcome;
    assert.deepEqual([saved.accepted, saved.dispatchStatus], [false, status], failing);
  }
});
