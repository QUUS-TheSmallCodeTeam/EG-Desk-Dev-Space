import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('mergeLocalChatRuns does not let a no-seq incoming run overwrite a seq-bearing run of equal completion', () => {
  const res = Chat.mergeLocalChatRuns(
    [{ localRunId: 'lr1', localSeq: 10, status: 'completed', summary: 'SEQ10' }],
    [{ localRunId: 'lr1', status: 'completed', summary: 'NO_SEQ_OLD' }],
  );
  assert.equal(res.length, 1);
  assert.equal(res[0].localSeq, 10);
  assert.equal(res[0].summary, 'SEQ10');
});

test('mergeChatSnapshot ignores null context.briefings entries and non-array context.captures/packets', () => {
  const st = Chat.createChatProtocolState();
  const [run] = Chat.mergeChatSnapshot(st, {
    conversationId: 'c1',
    runs: [{ runId: 'r1', briefing: { id: 'b1' }, context: { briefings: [null] } }],
  }, 't1');
  assert.deepEqual(run.briefing, { id: 'b1' });

  const [run2] = Chat.mergeChatSnapshot(st, {
    conversationId: 'c1',
    runs: [{ runId: 'r1', context: { captures: 'corrupt', packets: { bad: true } } }],
  }, 't1', { preserveLiveReadReceipts: true });
  assert.deepEqual(run2.contextCaptures, []);
  assert.deepEqual(run2.contextPackets, []);
});

test('planProposalsForThread skips null entries in store.plans', () => {
  const rows = Chat.planProposalsForThread({ plans: [null, { planId: 'plan-1', clientThreadId: 't1', order: 1 }] }, { id: 't1' });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].planId, 'plan-1');
});

test('settleReconciledRequests returns 0 when state.requests is null or missing', () => {
  assert.equal(Chat.settleReconciledRequests({ requests: null }, 't1', { historyComplete: true, truncated: false }), 0);
  assert.equal(Chat.settleReconciledRequests(null, 't1', { historyComplete: true, truncated: false }), 0);
});
