import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('settleReconciledRequests ignores null or empty clientThreadId', () => {
  const state = Chat.createChatProtocolState();
  state.requests.r1 = { requestId: 'r1', localThreadId: null, clientThreadId: null, status: 'unconfirmed' };
  state.requests.r2 = { requestId: 'r2', localThreadId: '', clientThreadId: '', status: 'unconfirmed' };
  assert.equal(Chat.settleReconciledRequests(state, null, { historyComplete: true, truncated: false }), 0);
  assert.equal(Chat.settleReconciledRequests(state, '', { historyComplete: true, truncated: false }), 0);
  assert.equal(state.requests.r1.status, 'unconfirmed');
  assert.equal(state.requests.r2.status, 'unconfirmed');
});

test('createChatEpochScope.valid returns false for null or undefined tokens', () => {
  const scope = Chat.createChatEpochScope();
  assert.equal(scope.valid(null), false);
  assert.equal(scope.valid(undefined), false);
  assert.equal(scope.valid({}), false);
});

test('reconcileImportedLocalHistoryThread ignores null entries in page.events without throwing', () => {
  const rec = {
    clientThreadId: 't1',
    importId: 'firefox-pref:egdesk.deskSession.v1:t1',
    threadSnapshot: { id: 't1', localConversationId: 'old', messages: [{ id: 'm1', role: 'user', content: 'hi' }] },
  };
  const cur = { id: 't1', localConversationId: 'old', messages: [{ id: 'm1', role: 'user', content: 'hi' }] };
  const page = { protocolVersion: 1, thread: { clientThreadId: 't1', localConversationId: 'new', conversationId: null }, events: [null] };
  assert.equal(Chat.reconcileImportedLocalHistoryThread(cur, page, rec), cur);
});

test('projectLocalRunRelations falls back to context.outputs when run.outputs has only invalid entries', () => {
  const validOut = {
    id: '11111111-1111-1111-1111-111111111111',
    outputKey: 'doc',
    version: 1,
    title: 'T',
    conversationId: 'c1',
    runId: 'r1',
    answerId: 'c1/r1',
  };
  const msgs = [{ id: 'm1', role: 'assistant', localRunId: 'lr1', conversationId: 'c1', runId: 'r1', answerId: 'c1/r1', content: 'ans' }];
  const runs = [{ localRunId: 'lr1', conversationId: 'c1', runId: 'r1', answerId: 'c1/r1', outputs: [null], context: { outputs: [validOut] } }];
  const projected = Chat.projectLocalRunRelations(msgs, runs);
  assert.equal(projected[0].outputs?.length, 1);
  assert.equal(projected[0].outputs[0].id, validOut.id);
});

test('planProposalPlacement ignores null entries in messages without throwing', () => {
  const placed = Chat.planProposalPlacement(
    [{ runId: 'r1', status: 'proposed' }],
    [{ id: 'm1', role: 'assistant', runId: 'r1', content: 'ok' }, null],
  );
  assert.equal(placed.byMessageId.get('m1')?.length, 1);
  assert.equal(placed.trailing.length, 0);
});
