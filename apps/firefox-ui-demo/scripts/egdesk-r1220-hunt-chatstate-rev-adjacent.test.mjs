import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('requestBelongsToThread does not match via missing or empty thread IDs', () => {
  assert.equal(Chat.requestBelongsToThread({ localThreadId: undefined, clientThreadId: null }, { title: 'no-id' }), false);
  assert.equal(Chat.requestBelongsToThread({ localThreadId: '', clientThreadId: '' }, { id: '' }), false);
  assert.equal(Chat.requestBelongsToThread({ localThreadId: 't1', clientThreadId: null }, { id: 't1' }), true);
  assert.equal(Chat.requestBelongsToThread({ localThreadId: null, clientThreadId: 'b1' }, { id: 't1', clientBindingId: 'b1' }), true);
});

test('separateChatWork ignores null entries inside activities', () => {
  const res = Chat.separateChatWork({
    localRunId: 'lr1',
    messages: [{ role: 'assistant', phase: 'commentary', id: 'n1', text: 'note' }],
    activities: [null],
  });
  assert.equal(res.messages.length, 0);
  assert.equal(res.activities.length, 1);
  assert.equal(res.activities[0].kind, 'workNote');
});

test('mergeChatSnapshot guards null items in messages/activities/pendingApprovals and non-array context.briefings', () => {
  const st = Chat.createChatProtocolState();
  const [run] = Chat.mergeChatSnapshot(st, {
    conversationId: 'c1',
    runs: [{
      runId: 'r1',
      messages: [null, { id: 'm1', role: 'assistant', text: 'ok' }],
      activities: [null, { id: 'a1', kind: 'tool' }],
      pendingApprovals: [null, { approvalId: 'ap1', status: 'pending' }],
      context: { briefings: { length: 1 } },
    }],
  }, 't1');
  assert.equal(run.messages.length, 1);
  assert.equal(run.activities.length, 1);
  assert.equal(run.pendingApprovals.length, 1);
  assert.equal(run.pendingApprovals[0].id, 'ap1');
});

test('mergeChatSnapshot does not clear valid incoming.outputs when context.outputs has only invalid entries', () => {
  const st = Chat.createChatProtocolState();
  const validOut = { id: '11111111-1111-1111-1111-111111111111', outputKey: 'doc', version: 1, title: 'T' };
  const [run] = Chat.mergeChatSnapshot(st, {
    conversationId: 'c1',
    runs: [{ runId: 'r1', outputs: [validOut], context: { outputs: [null] } }],
  }, 't1');
  assert.equal(run.outputs.length, 1);
  assert.equal(run.outputs[0].id, validOut.id);
});

test('planProposalPlacement and settleReconciledRequests skip null entries safely', () => {
  const placed = Chat.planProposalPlacement([null], []);
  assert.equal(placed.byMessageId.size, 0);
  assert.equal(placed.trailing.length, 0);

  const st = Chat.createChatProtocolState();
  st.requests.r1 = null;
  st.requests.r2 = { requestId: 'r2', localThreadId: 't1', clientThreadId: 't1', status: 'unconfirmed' };
  assert.equal(Chat.settleReconciledRequests(st, 't1', { historyComplete: true, truncated: false }), 1);
  assert.equal(st.requests.r2.status, 'reconciled');
});
