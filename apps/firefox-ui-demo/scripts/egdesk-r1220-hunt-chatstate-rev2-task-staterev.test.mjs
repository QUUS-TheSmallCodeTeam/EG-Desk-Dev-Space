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

test('taskBoardWithState stale read A (ifRev=1) arriving before newer read B (ifRev=2) does not block B approvals', () => {
  let board = Chat.taskBoardWithGraph(Chat.createTaskBoard(), g1); // rev=1
  const ifRevA = Chat.taskBoardEntry(board, 'g1').rev;
  board = Chat.taskBoardWithGraph(board, g2); // rev=2
  const ifRevB = Chat.taskBoardEntry(board, 'g1').rev;
  board = Chat.taskBoardWithGraph(board, g2); // rev=3

  // Older read A finishes first with empty approvals.
  board = Chat.taskBoardWithState(board, { graph: g1, native: { boardId: 'b1', scope, approvals: [] } }, { ifRev: ifRevA });
  assert.equal(Chat.taskBoardEntry(board, 'g1').stateRev, 2);

  // Newer read B finishes next with pending approval ap1.
  board = Chat.taskBoardWithState(board, {
    graph: g2,
    native: { boardId: 'b1', scope, approvals: [{ approvalId: 'ap1', taskId: 't1', status: 'pending' }] },
  }, { ifRev: ifRevB });
  const entry = Chat.taskBoardEntry(board, 'g1');
  assert.equal(entry.stateRev, 3);
  assert.equal(Chat.taskApprovalId(entry, 't1'), 'ap1');
});

test('taskBoardWithState rejects non-safe-integer ifRev values (Infinity, null, NaN)', () => {
  let cleared = Chat.taskBoardWithState(Chat.createTaskBoard(), {
    graph: g2,
    native: { boardId: 'b1', scope, approvals: [] },
  });
  cleared = Chat.taskBoardWithState(cleared, {
    graph: g2,
    native: { boardId: 'b1', scope, approvals: [{ approvalId: 'ap1', taskId: 't1', status: 'pending' }] },
  }, { ifRev: Infinity });
  assert.equal(Chat.taskApprovalId(Chat.taskBoardEntry(cleared, 'g1'), 't1'), null);

  for (const badIfRev of [null, NaN, -1]) {
    let board = Chat.taskBoardWithGraph(Chat.createTaskBoard(), g2); // stateRev=0
    board = Chat.taskBoardWithState(board, {
      graph: g2,
      native: { boardId: 'b1', scope, approvals: [{ approvalId: 'ap1', taskId: 't1', status: 'pending' }] },
    }, { ifRev: badIfRev });
    assert.equal(Chat.taskApprovalId(Chat.taskBoardEntry(board, 'g1'), 't1'), null);
  }
});
