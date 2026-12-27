import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

test('runsForThread does not match unrelated runs via missing IDs and skips null localRuns', () => {
  const state = Chat.createChatProtocolState();
  state.runs['c1/r1'] = { conversationId: 'c1', runId: 'r1', clientThreadId: null };
  assert.deepEqual(Chat.runsForThread(state, { title: 'no-id' }), []);

  state.runs['c2/r2'] = { conversationId: 'c2', runId: 'r2', localThreadId: 't1' };
  const result = Chat.runsForThread(state, { id: 't1', localRuns: [null, { localRunId: 'lr-ok' }] });
  assert.equal(result.length, 2);
});

test('findForkSourceThread ignores empty or undefined thread ids and non-string clientThreadId', () => {
  assert.equal(Chat.findForkSourceThread([{ title: 'no-id' }], { clientThreadId: 'undefined-binding-1' }), null);
  assert.equal(Chat.findForkSourceThread([{ id: '', title: 'empty-id' }], { clientThreadId: '-binding-1' }), null);
  assert.equal(Chat.findForkSourceThread([{ id: 't1' }], { clientThreadId: 123 }), null);
  assert.equal(Chat.findForkSourceThread([{ id: 't1' }], { clientThreadId: 't1-binding-9' })?.id, 't1');
});

test('findResultCardMessage does not match unrelated thread when source.threadId is missing', () => {
  assert.equal(Chat.findResultCardMessage([{ title: 'no-id', messages: [] }], { messageId: 'm1' }), null);
});

test('addBrowserUserControlNotice returns empty list when limit is 0', () => {
  const list = [{ id: 'a', seq: 1, clientThreadId: 't1', at: 1 }];
  assert.deepEqual(Chat.addBrowserUserControlNotice(list, { clientThreadId: 't1', at: 2 }, 0), []);
});

test('planProposalsWithPlan does not rewind terminal statuses on late frames', () => {
  let completed = Chat.planProposalsWithPlan(Chat.createPlanProposals(), { planId: 'plan-1', status: 'completed', tasks: [] });
  completed = Chat.planProposalsWithPlan(completed, { planId: 'plan-1', status: 'approved', tasks: [] });
  assert.equal(completed.plans[0].status, 'completed');

  let rejected = Chat.planProposalsWithPlan(Chat.createPlanProposals(), { planId: 'plan-2', status: 'rejected', tasks: [] });
  rejected = Chat.planProposalsWithPlan(rejected, { planId: 'plan-2', status: 'approved', tasks: [] });
  assert.equal(rejected.plans[0].status, 'rejected');

  let cancelled = Chat.planProposalsWithPlan(Chat.createPlanProposals(), { planId: 'plan-3', status: 'cancelled', tasks: [] });
  cancelled = Chat.planProposalsWithPlan(cancelled, { planId: 'plan-3', status: 'completed', tasks: [] });
  assert.equal(cancelled.plans[0].status, 'cancelled');
});

test('taskBoardWithState does not overwrite approvals when ifRev is stale', () => {
  const g = {
    graphId: 'g1',
    activated: true,
    tasks: [{ taskId: 't1', status: 'approval-required', approvalRequested: true, gates: [{ gateId: 'gt1', kind: 'approval', status: 'waiting' }] }],
  };
  let board = Chat.taskBoardWithState(Chat.createTaskBoard(), {
    graph: g,
    native: { boardId: 'b1', scope: { graphId: 'g1', requestId: 'rq1', runId: 'r1', parentTaskId: null, requestedBy: 'u1' }, approvals: [] },
  });
  board = Chat.taskBoardWithGraph(board, g);
  board = Chat.taskBoardWithState(board, {
    graph: g,
    native: { boardId: 'b1', approvals: [{ approvalId: 'ap1', taskId: 't1', status: 'pending' }] },
  }, { ifRev: 0 });
  assert.deepEqual(board.graphs[0].approvals, []);
});

test('projectRunMessages skips null entries in run.messages without throwing', () => {
  const projected = Chat.projectRunMessages([], { conversationId: 'c1', runId: 'r1', answerId: 'c1/r1', messages: [null, { id: 'm1', role: 'assistant', text: 'ok' }] });
  assert.equal(projected.length, 1);
  assert.equal(projected[0].content, 'ok');
});
