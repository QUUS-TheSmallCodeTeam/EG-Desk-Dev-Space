import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const row = (id, status, extra = {}) => ({ id, role: 'user', content: `글 ${id}`, status, requestId: `request-${id}`, createdAt: 10, ...extra });
const room = messages => ({ id: 'room', type: 'dm', title: 'Codex', engineId: 'codex', localConversationId: 'local', messages });
const messages = [row('old', 'accepted', { localSeq: 2 }), { id: 'answer', role: 'assistant', content: '답', status: 'complete', localSeq: 5 }, row('sent', 'complete'),
  row('refused', 'failed'), row('unknown', 'unconfirmed'), { id: 'broken', role: 'assistant', content: '답', status: 'failed' }];

test('a message that never got through is kept over a restart, since the chat store has no copy of it', () => {
  const saved = ChatState.compactDeskChatForRecord({ chat: { threads: [room(messages)] } }, { bridgeBacked: true }).chat.threads[0];
  assert.deepEqual(saved.messages.map(message => message.id), ['refused', 'unknown'], 'what the store holds is still not written twice');
  const line = source.split('\n').find(text => text.includes('deskRecordBridgeBacked && thread.localConversationId ?'));
  const pick = new Function('ChatState', 'deskRecordBridgeBacked', 'thread', 'state', `return ({ ${line.slice(line.indexOf('messages:')).replace(/,\s*$/, '')} }).messages;`);
  const state = { codex: {} };
  assert.deepEqual(pick(ChatState, true, room(messages), state).map(message => message.id), ['refused', 'unknown']);
  assert.equal(pick(ChatState, false, room(messages), state).length, messages.length);
  // A message on its way still stands in the box, so the record does not hold it a second time.
  const sending = { codex: { sendingDrafts: { room: { messageId: 'going' } } } };
  assert.deepEqual(pick(ChatState, true, room([...messages, row('going', 'submitting')]), sending).map(message => message.id), ['refused', 'unknown']);
});

test('on return it sits with the stored conversation, and a message that did arrive after all is shown once', () => {
  const stored = [{ ...row('old', 'accepted'), localMessageId: 'm-old', localSeq: 2, localHistory: true },
    { ...row('unknown', 'accepted'), id: 'm-unknown', localMessageId: 'm-unknown', localSeq: 7, localHistory: true }];
  const saved = ChatState.compactDeskChatForRecord({ chat: { threads: [room(messages)] } }, { bridgeBacked: true }).chat.threads[0];
  const back = ChatState.hydrateLocalChatThread(saved, { clientThreadId: 'room', localConversationId: 'local', messages: stored, runs: [], threadSnapshot: { id: 'room' } }, {});
  assert.deepEqual(back.messages.map(message => message.content).sort(), ['글 old', '글 refused', '글 unknown']);
  assert.equal(back.messages.find(message => message.content === '글 refused').status, 'failed');
});
