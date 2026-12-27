import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openTaskGraph } from './egdesk-task-graph.mjs';

function scopeOf(spec) {
  return {
    graphId: spec.graphId,
    requestId: spec.requestId,
    runId: spec.runId,
    parentTaskId: spec.parentTaskId,
    requestedBy: spec.requestedBy,
  };
}

function taskOf(runtime, graphId, taskId) {
  return runtime.getGraph(graphId).tasks.find((entry) => entry.taskId === taskId);
}

test('retryTask resets approvalDeliveryUncertain so retry approval failures are journaled', async (t) => {
  const valid = new Set();
  let approvalCalls = 0;
  let approvalContext = null;
  let executeContext = null;
  const spec = {
    graphId: 'g-retry-approval',
    requestId: 'req-retry-approval',
    runId: 'run-retry-approval',
    parentTaskId: null,
    requestedBy: 'local-user',
    tasks: [{
      taskId: 't1',
      ownerId: 'owner-1',
      sourceRef: 'source-1',
      dependsOn: [],
      approvalRequired: true,
    }],
  };

  const runtime = await openTaskGraph({
    execute(context) {
      executeContext = context;
      return undefined;
    },
    interrupt() { return undefined; },
    requestApproval(context) {
      approvalCalls += 1;
      approvalContext = context;
      throw new Error(`approval delivery fail ${approvalCalls}`);
    },
    verifyReceipt({ receipt }) {
      return valid.has(receipt.receiptId);
    },
  });
  t.after(() => runtime.close());

  await runtime.submitGraph(spec);
  await runtime.activateGraph(scopeOf(spec));
  for (let i = 0; i < 10 && !taskOf(runtime, spec.graphId, 't1').approvalDeliveryUncertain; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(taskOf(runtime, spec.graphId, 't1').approvalDeliveryUncertain, true);
  assert.equal(runtime.getEvents().filter((e) => e.type === 'task-approval-delivery-uncertain').length, 1);

  valid.add('approve-1');
  await runtime.approveTask({
    receiptId: 'approve-1',
    outcome: 'approved',
    binding: structuredClone(approvalContext.binding),
    evidenceRefs: [],
  });
  valid.add('fail-1');
  await runtime.recordOutcome({
    receiptId: 'fail-1',
    outcome: 'failed',
    binding: structuredClone(executeContext.binding),
    evidenceRefs: [],
  });

  await runtime.retryTask({ ...scopeOf(spec), taskId: 't1', operationId: 'retry-1' });
  for (let i = 0; i < 10 && approvalCalls < 2; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (let i = 0; i < 10 && runtime.getEvents().filter((e) => e.type === 'task-approval-delivery-uncertain').length < 2; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.equal(approvalCalls, 2);
  assert.equal(
    runtime.getEvents().filter((e) => e.type === 'task-approval-delivery-uncertain').length,
    2,
    'retry approval delivery failure must journal a new uncertain event',
  );
  assert.equal(taskOf(runtime, spec.graphId, 't1').approvalDeliveryUncertain, true);
});
