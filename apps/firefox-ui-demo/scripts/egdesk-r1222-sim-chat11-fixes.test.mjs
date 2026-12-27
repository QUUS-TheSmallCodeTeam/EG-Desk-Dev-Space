import test from 'node:test';
import assert from 'node:assert/strict';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const profiles = [{ id: 'builder', name: '구현 담당 2', avatar: null }, { id: 'writer', name: '작가', avatar: { kind: 'emoji', value: '🦉', color: '#a9c5a9' } }];
/** One answer as the store gives it back after a restart, with the start of its run. */
const restored = (start, { engine = 'codex', saved = {}, events } = {}) => ChatState.hydrateLocalChatThread(
  { id: 'room', type: 'dm', title: 'Codex', localConversationId: 'local', messages: [] },
  { clientThreadId: 'room', localConversationId: 'local', threadSnapshot: { id: 'room' },
    messages: [{ id: 'q', localMessageId: 'q', role: 'user', content: '질문', localRunId: 'run', localSeq: 1 }, { id: 'a', localMessageId: 'a', role: 'assistant', content: '답', status: 'complete', localRunId: 'run', localSeq: 2, ...saved }],
    runs: [{ localRunId: 'run', engine: { id: engine }, status: 'completed' }],
    events: events || [{ event: 'run.started', localRunId: 'run', details: start }] }, { profiles }).messages;

test('an answer read back from the store carries the name of whoever gave it', () => {
  assert.deepEqual([restored({})[1].authorName, restored({}, { engine: 'claude' })[1].authorName, restored({}, { engine: 'antigravity' })[1].authorName], ['Codex', 'Claude', 'Antigravity']);
  const lead = restored({ board: { profileId: 'builder', label: '구현 담당', reason: 'lead' }, profileBinding: { profileId: 'builder' } })[1];
  assert.deepEqual([lead.authorName, lead.boardMemberProfileId], ['구현 담당', 'builder'], 'a Board room: the name it was called by');
  const agent = restored({ profileBinding: { profileId: 'writer', revision: 1 } })[1];
  assert.deepEqual([agent.authorName, agent.authorAvatar?.value, agent.boardMemberProfileId], ['작가', '🦉', undefined]);
  assert.equal(restored({})[0].authorName, undefined, "the person's own message is not touched");
});

test('a name already shown stays, and an answer whose author cannot be told stays unnamed', () => {
  assert.equal(restored({}, { saved: { authorName: '옛 이름' } })[1].authorName, '옛 이름');
  assert.equal(restored({ profileBinding: { profileId: 'removed' } })[1].authorName, undefined, 'an Agent that is gone is not called Codex');
  assert.equal(restored({}, { events: [] })[1].authorName, undefined);
  assert.equal(restored({}, { engine: 'other' })[1].authorName, undefined);
});

test('a long answer whose run started on an earlier page of the history is named too', () => {
  const page = (events, runs, messages) => ({ clientThreadId: 'room', localConversationId: 'local', threadSnapshot: { id: 'room' }, events, runs, messages });
  const first = ChatState.hydrateLocalChatThread({ id: 'room', type: 'dm', localConversationId: 'local', messages: [] },
    page([{ event: 'run.started', localRunId: 'run', details: {} }], [{ localRunId: 'run', engine: { id: 'codex' }, status: 'running' }], []), { profiles });
  const second = ChatState.hydrateLocalChatThread(first, page([], [{ localRunId: 'run', engine: { id: 'codex' }, status: 'completed' }],
    [{ id: 'a', localMessageId: 'a', role: 'assistant', content: '답', status: 'complete', localRunId: 'run', localSeq: 240 }]), { profiles });
  assert.equal(second.messages[0].authorName, 'Codex');
});

test('a question that was answered does not come back as unread', () => {
  assert.deepEqual(restored({})[0].readBy, ['나', 'Codex']);
  assert.equal(restored({}, { events: [] })[0].readBy, undefined, 'nobody is counted as a reader without a name');
  const rows = ChatState.readByAnswerers([{ role: 'user', readBy: ['나', '검토 담당'] }, { role: 'assistant', authorName: '검토 담당' }, { role: 'user' }, { role: 'assistant', authorName: '구현 담당' }, { role: 'user' }]);
  assert.deepEqual(rows.map(row => row.readBy), [['나', '검토 담당', '구현 담당'], undefined, ['나', '구현 담당'], undefined, undefined], 'what was written after the last answer is still unread');
});
