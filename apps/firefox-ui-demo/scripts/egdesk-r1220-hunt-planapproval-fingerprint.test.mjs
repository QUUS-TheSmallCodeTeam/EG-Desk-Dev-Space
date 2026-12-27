import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAN_SINGLE_APPROVAL_COPY,
  computePlanFingerprint,
  createPlanApprovalRegistry,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

function makeChatEntryPlan(extra = {}) {
  return {
    planId: 'plan-r1220-3',
    status: 'proposed',
    title: 'Weekly summary',
    conversationId: 'conv-A',
    clientThreadId: 'room-A',
    runId: 'run-1',
    engineId: 'codex',
    steps: [
      { taskId: 'collect', title: 'Collect', resumeIn: 'sameThread', dependsOn: [], gates: [] },
    ],
    ...extra,
  };
}

test('top-level conversationId/clientThreadId/runId/engineId changes bust fingerprint and reject stale approval', () => {
  const base = makeChatEntryPlan();
  const baseFp = computePlanFingerprint(base);
  assert.match(baseFp, /^sha256:[0-9a-f]{64}$/);

  for (const mutation of [
    { conversationId: 'conv-B' },
    { clientThreadId: 'room-B' },
    { runId: 'run-2' },
    { engineId: 'gemini' },
  ]) {
    const mutated = makeChatEntryPlan(mutation);
    assert.notEqual(computePlanFingerprint(mutated), baseFp, `fingerprint must change for ${JSON.stringify(mutation)}`);

    const reg = createPlanApprovalRegistry();
    assert.equal(reg.recordExplicitApproval(base).approved, true);
    const verdict = reg.canProceedWithoutSecondConfirm(mutated, { enabled: true });
    assert.equal(verdict.allow, false);
    assert.equal(verdict.reason, 'content_changed');
    assert.equal(verdict.message, PLAN_SINGLE_APPROVAL_COPY.contentChanged);
    assert.equal(reg.hasToken(base.planId), false);
  }
});

test('rev change busts fingerprint and rejects stale approval even when version is also set', () => {
  const v1r1 = makeChatEntryPlan({ version: 'v1', rev: 1 });
  const v1r2 = makeChatEntryPlan({ version: 'v1', rev: 2 });
  const v1rStr = makeChatEntryPlan({ version: 'v1', rev: 'rev-2' });

  assert.notEqual(computePlanFingerprint(v1r1), computePlanFingerprint(v1r2));
  assert.notEqual(computePlanFingerprint(v1r1), computePlanFingerprint(v1rStr));

  const reg = createPlanApprovalRegistry();
  assert.equal(reg.recordExplicitApproval(v1r1).approved, true);
  const verdict = reg.consumeApproval(v1r2, { enabled: true });
  assert.equal(verdict.allow, false);
  assert.equal(verdict.reason, 'content_changed');
  assert.equal(verdict.message, PLAN_SINGLE_APPROVAL_COPY.contentChanged);
  assert.equal(reg.hasToken(v1r1.planId), false);
});

test('top-level origin fields and rev respect single-read TOCTOU guarantee', () => {
  let convReads = 0;
  let threadReads = 0;
  let runReads = 0;
  let engineReads = 0;
  let revReads = 0;

  const plan = {
    planId: 'plan-r1220-3-reads',
    status: 'proposed',
    version: 'v1',
    get rev() { revReads += 1; return 3; },
    get conversationId() { convReads += 1; return 'conv-1'; },
    get clientThreadId() { threadReads += 1; return 'room-1'; },
    get runId() { runReads += 1; return 'run-1'; },
    get engineId() { engineReads += 1; return 'codex'; },
    steps: [{ taskId: 't1', title: 'Step 1' }],
  };

  assert.match(computePlanFingerprint(plan), /^sha256:[0-9a-f]{64}$/);
  assert.equal(convReads, 1);
  assert.equal(threadReads, 1);
  assert.equal(runReads, 1);
  assert.equal(engineReads, 1);
  assert.equal(revReads, 1);
});
