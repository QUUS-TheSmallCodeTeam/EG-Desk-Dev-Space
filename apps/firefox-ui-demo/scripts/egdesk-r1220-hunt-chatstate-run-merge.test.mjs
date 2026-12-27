import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('mergeLocalChatRuns deduplicates duplicate runs inside current and keeps the newer status', () => {
  const older = { localRunId: 'lr1', localSeq: 1, status: 'running' };
  const newer = { localRunId: 'lr1', localSeq: 5, status: 'completed' };
  const merged = Chat.mergeLocalChatRuns([older, newer], []);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].localSeq, 5);
  assert.equal(merged[0].status, 'completed');
});

test('mergeLocalChatRuns does not rewind terminal status at equal localSeq or for unavailable status', () => {
  const sameSeq = Chat.mergeLocalChatRuns(
    [{ localRunId: 'lr1', localSeq: 5, status: 'completed' }],
    [{ localRunId: 'lr1', localSeq: 5, status: 'running' }],
  );
  assert.equal(sameSeq[0].status, 'completed');

  const unavailable = Chat.mergeLocalChatRuns(
    [{ localRunId: 'lr2', status: 'unavailable' }],
    [{ localRunId: 'lr2', status: 'running' }],
  );
  assert.equal(unavailable[0].status, 'unavailable');
});

test('separateChatWork ignores non-array activities instead of spreading characters or throwing', () => {
  const withString = Chat.separateChatWork({
    localRunId: 'lr1',
    messages: [{ role: 'assistant', phase: 'commentary', id: 'n1', text: 'note' }],
    activities: 'corrupt',
  });
  assert.equal(withString.messages.length, 0);
  assert.equal(withString.activities.length, 1);
  assert.equal(withString.activities[0].kind, 'workNote');

  const withObject = Chat.separateChatWork({
    localRunId: 'lr2',
    messages: [{ role: 'assistant', phase: 'commentary', id: 'n2', text: 'note' }],
    activities: { bad: true },
  });
  assert.equal(withObject.activities.length, 1);
  assert.equal(withObject.activities[0].kind, 'workNote');
});
