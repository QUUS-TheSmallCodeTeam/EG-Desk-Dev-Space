import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('mergeLocalChatMessages keeps newer persisted duplicate and commentary phase when rows arrive out of order', () => {
  const newer = { localMessageId: 'lm1', role: 'assistant', localSeq: 10, status: 'complete', content: 'FINAL ANSWER' };
  const older = { localMessageId: 'lm1', role: 'assistant', localSeq: 5, status: 'streaming', content: 'PART' };
  const merged = Chat.mergeLocalChatMessages([], [newer, older]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].localSeq, 10);
  assert.equal(merged[0].status, 'complete');
  assert.equal(merged[0].content, 'FINAL ANSWER');

  const note = { localMessageId: 'lm2', role: 'assistant', phase: 'commentary', localSeq: 1, status: 'complete', content: 'internal note' };
  const bare = { localMessageId: 'lm2', role: 'assistant', phase: null, localSeq: 2, status: 'complete', content: 'internal note' };
  assert.deepEqual(Chat.mergeLocalChatMessages([], [note, bare]), []);
});

test('mergeLocalChatMessages does not merge messages from different localRunId when one lacks localMessageId', () => {
  const stored = { localMessageId: 'lm1', localRunId: 'run-1', id: 'item-1', role: 'assistant', content: 'run 1 answer' };
  const live = { localRunId: 'run-2', id: 'item-1', role: 'assistant', content: 'run 2 answer' };
  const merged = Chat.mergeLocalChatMessages([live], [stored]);
  assert.equal(merged.length, 2);
  assert.deepEqual(new Set(merged.map(m => m.content)), new Set(['run 1 answer', 'run 2 answer']));
});

test('mergeLocalChatMessages sort order is permutation-invariant with mixed localSeq and createdAt', () => {
  const a = { id: 'a', localMessageId: 'la', role: 'user', localSeq: 1, createdAt: 300, content: 'A' };
  const b = { id: 'b', localMessageId: 'lb', role: 'user', createdAt: 200, content: 'B' };
  const c = { id: 'c', localMessageId: 'lc', role: 'user', localSeq: 2, createdAt: 100, content: 'C' };
  const orders = new Set([
    [a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a],
  ].map(perm => Chat.mergeLocalChatMessages(perm, []).map(m => m.id).join(',')));
  assert.equal(orders.size, 1);
  assert.equal([...orders][0], 'a,c,b');

  // Mixed finite createdAt and non-finite createdAt must also stay transitive.
  const t1 = { id: 't1', localMessageId: 'lt1', role: 'user', createdAt: 100, content: '1' };
  const t2 = { id: 't2', localMessageId: 'lt2', role: 'user', createdAt: NaN, content: '2' };
  const t3 = { id: 't3', localMessageId: 'lt3', role: 'user', createdAt: 50, content: '3' };
  const timeOrders = new Set([
    [t1, t2, t3], [t1, t3, t2], [t2, t1, t3], [t2, t3, t1], [t3, t1, t2], [t3, t2, t1],
  ].map(perm => Chat.mergeLocalChatMessages(perm, []).map(m => m.id).join(',')));
  assert.equal(timeOrders.size, 1);
  assert.equal([...timeOrders][0], 't3,t1,t2');
});

test('normalizeLocalHistoryPage keeps newer event message and commentary phase when events arrive out of order', () => {
  const page = {
    protocolVersion: 1,
    thread: { clientThreadId: 't1', localConversationId: 'lc1' },
    events: [
      { seq: 10, localRunId: 'lr1', localMessageId: 'lm1', event: 'message.completed', details: { message: { role: 'assistant', status: 'complete', text: 'FINAL' } } },
      { seq: 5, localRunId: 'lr1', localMessageId: 'lm1', event: 'message.delta', details: { message: { role: 'assistant', status: 'streaming', text: 'PART' } } },
      { seq: 11, localRunId: 'lr1', localMessageId: 'lm2', event: 'message.completed', details: { message: { role: 'assistant', phase: 'commentary', status: 'complete', text: 'internal' } } },
      { seq: 12, localRunId: 'lr1', localMessageId: 'lm2', event: 'message.completed', details: { message: { role: 'assistant', phase: null, status: 'complete', text: 'internal' } } },
    ],
    messages: [],
    runs: [],
  };
  const norm = Chat.normalizeLocalHistoryPage(page, 't1');
  assert.equal(norm.messages.length, 1);
  assert.equal(norm.messages[0].localSeq, 10);
  assert.equal(norm.messages[0].status, 'complete');
  assert.equal(norm.messages[0].content, 'FINAL');
});
