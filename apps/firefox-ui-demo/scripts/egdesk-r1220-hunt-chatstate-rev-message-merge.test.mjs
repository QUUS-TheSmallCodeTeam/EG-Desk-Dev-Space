import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('normalizeLocalHistoryPage does not wipe valid incoming IDs with undefined own properties on newer event', () => {
  const page = {
    protocolVersion: 1,
    thread: { clientThreadId: 't1', localConversationId: 'lc1' },
    events: [
      { seq: 10, localMessageId: 'lm1', event: 'message.completed', details: { message: { role: 'assistant', status: 'complete', text: 'FINAL' } } },
      { seq: 5, localRunId: 'lr1', localMessageId: 'lm1', messageId: 'msg-native-1', event: 'message.delta', details: { message: { role: 'assistant', status: 'streaming', text: 'PART' } } },
    ],
    messages: [],
    runs: [],
  };
  const norm = Chat.normalizeLocalHistoryPage(page, 't1');
  assert.equal(norm.messages.length, 1);
  assert.equal(norm.messages[0].content, 'FINAL');
  assert.equal(norm.messages[0].localRunId, 'lr1');
  assert.equal(norm.messages[0].messageId, 'msg-native-1');
  assert.equal(norm.messages[0].providerItemId, 'msg-native-1');
});

test('mergeLocalChatMessages still merges matching localMessageId even if localRunId differs', () => {
  const a = { localMessageId: 'lm-same', localRunId: 'r1', role: 'assistant', content: 'A', status: 'streaming' };
  const b = { localMessageId: 'lm-same', localRunId: 'r2', role: 'assistant', content: 'B', status: 'complete' };
  const merged = Chat.mergeLocalChatMessages([b], [a]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].content, 'B');
  assert.equal(merged[0].status, 'complete');
});

test('mergeLocalChatMessages does not let a no-seq persisted duplicate overwrite a seq-bearing message of equal completion', () => {
  const merged = Chat.mergeLocalChatMessages([], [
    { localMessageId: 'lm1', localSeq: 10, role: 'assistant', status: 'complete', content: 'SEQ10' },
    { localMessageId: 'lm1', role: 'assistant', status: 'complete', content: 'NO_SEQ_OLD' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].localSeq, 10);
  assert.equal(merged[0].content, 'SEQ10');
});
