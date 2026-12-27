import test from 'node:test';
import assert from 'node:assert/strict';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';

const scope = { graphId: 'g1', requestId: 'rq1', runId: 'r1', parentTaskId: null, requestedBy: 'u1' };
const g1 = {
  graphId: 'g1',
  activated: true,
  tasks: [{ taskId: 't1', status: 'queued', approvalRequested: false, gates: [] }],
};
const g2 = {
  graphId: 'g1',
  activated: true,
  tasks: [{ taskId: 't1', status: 'approval-required', approvalRequested: true, gates: [{ gateId: 'gt1', kind: 'approval', status: 'waiting' }] }],
};
const statePayload = {
  graph: g2,
  native: {
    boardId: 'b1',
    scope,
    approvals: [{ approvalId: 'ap1', taskId: 't1', status: 'pending' }],
  },
};

function approvalButtonState(board) {
  const entry = Chat.taskBoardEntry(board, 'g1');
  const view = Chat.taskBoardView(board);
  const condition = view.groups[0]?.tasks[0]?.conditions[0];
  return {
    boardId: entry?.boardId ?? null,
    approvalId: Chat.taskApprovalId(entry, 't1'),
    approvable: condition?.approvable ?? false,
    mine: view.counts?.mine ?? 0,
  };
}

test('taskBoardWithState preserves approvals when task.graph SSE arrives before in-flight GET /tasks/state resolves', () => {
  let board = Chat.taskBoardWithGraph(Chat.createTaskBoard(), g1);
  const ifRev = Chat.taskBoardEntry(board, 'g1').rev;
  // SSE task.graph arrives while initial GET /tasks/state is still in flight.
  board = Chat.taskBoardWithGraph(board, g2);
  // Initial GET /tasks/state resolves with approvals.
  board = Chat.taskBoardWithState(board, statePayload, { ifRev });
  assert.deepEqual(approvalButtonState(board), {
    boardId: 'b1',
    approvalId: 'ap1',
    approvable: true,
    mine: 1,
  });
});

test('taskBoardWithState preserves approvals when task.graph SSE arrives after GET /tasks/state resolves', () => {
  let board = Chat.taskBoardWithGraph(Chat.createTaskBoard(), g1);
  const ifRev = Chat.taskBoardEntry(board, 'g1').rev;
  // GET /tasks/state resolves first.
  board = Chat.taskBoardWithState(board, statePayload, { ifRev });
  // Follow-up task.graph SSE arrives afterwards (carries no approvals).
  board = Chat.taskBoardWithGraph(board, g2);
  assert.deepEqual(approvalButtonState(board), {
    boardId: 'b1',
    approvalId: 'ap1',
    approvable: true,
    mine: 1,
  });
});

test('taskBoardWithState still rejects genuinely stale approvals from an earlier state read', () => {
  let board = Chat.taskBoardWithGraph(Chat.createTaskBoard(), g1);
  const staleIfRev = Chat.taskBoardEntry(board, 'g1').rev;
  // Newer state read completes first and clears approvals.
  board = Chat.taskBoardWithState(board, {
    graph: g2,
    native: { boardId: 'b1', scope, approvals: [] },
  }, { ifRev: staleIfRev });
  // Late stale state read from before that commit must not resurrect ap1.
  board = Chat.taskBoardWithState(board, statePayload, { ifRev: staleIfRev });
  assert.deepEqual(approvalButtonState(board), {
    boardId: 'b1',
    approvalId: null,
    approvable: false,
    mine: 0,
  });
});
