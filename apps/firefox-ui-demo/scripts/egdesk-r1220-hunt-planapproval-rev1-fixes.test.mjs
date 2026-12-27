import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAN_SINGLE_APPROVAL_COPY,
  computePlanFingerprint,
  createPlanApprovalRegistry,
  evaluatePlanSafetyGuards,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

function makeBasePlan(extra = {}) {
  return {
    planId: 'plan-rev1-1',
    status: 'proposed',
    title: 'Review follow-up plan',
    steps: [{ taskId: 't1', title: 'Step 1', resumeIn: 'sameThread', dependsOn: [], gates: [] }],
    ...extra,
  };
}

test('R1: origin object (including empty strings) never masks top-level origin field mutations', () => {
  const baseOrigin = {
    conversationId: 'conv-A',
    clientThreadId: 'room-A',
    runId: 'run-orig',
    engineId: 'codex',
  };

  const fields = [
    ['conversationId', 'conv-A', 'conv-EVIL'],
    ['clientThreadId', 'room-A', 'room-EVIL'],
    ['runId', 'run-orig', 'run-EVIL'],
    ['engineId', 'codex', 'engine-EVIL'],
  ];

  for (const [key, goodVal, evilVal] of fields) {
    const p1 = makeBasePlan({ origin: { ...baseOrigin }, [key]: goodVal });
    const p2 = makeBasePlan({ origin: { ...baseOrigin }, [key]: evilVal });
    assert.notEqual(
      computePlanFingerprint(p1),
      computePlanFingerprint(p2),
      `fingerprint must change when top-level ${key} mutates alongside origin`,
    );

    const reg = createPlanApprovalRegistry();
    assert.equal(reg.recordExplicitApproval(p1).approved, true);
    const verdict = reg.canProceedWithoutSecondConfirm(p2, { enabled: true });
    assert.equal(verdict.allow, false);
    assert.equal(verdict.reason, 'content_changed');
    assert.equal(verdict.message, PLAN_SINGLE_APPROVAL_COPY.contentChanged);
    assert.equal(reg.hasToken(p1.planId), false);
  }

  // Empty string in origin.* must also never mask top-level mutations.
  const empty1 = makeBasePlan({ origin: { conversationId: '' }, conversationId: 'conv-A' });
  const empty2 = makeBasePlan({ origin: { conversationId: '' }, conversationId: 'conv-B' });
  assert.notEqual(computePlanFingerprint(empty1), computePlanFingerprint(empty2));

  // Adding a top-level origin field where only origin existed also changes fingerprint.
  const originOnly = makeBasePlan({ origin: { conversationId: 'conv-A' } });
  const originPlusTop = makeBasePlan({ origin: { conversationId: 'conv-A' }, conversationId: 'conv-EVIL' });
  assert.notEqual(computePlanFingerprint(originOnly), computePlanFingerprint(originPlusTop));
});

test('R2: prototype-inherited sparse arrays fail closed and array length/elements are read once', () => {
  const proto = Object.create(Array.prototype);
  proto[0] = { taskId: 't0', title: 'from-proto' };
  const protoSparse = [];
  protoSparse.length = 1;
  Object.setPrototypeOf(protoSparse, proto);

  const g1 = evaluatePlanSafetyGuards(makeBasePlan({ steps: protoSparse }));
  assert.equal(g1.safeForSingleApproval, false);
  assert.equal(g1.blocked, true);
  assert.equal(g1.reason, 'invalid_plan');
  assert.equal(computePlanFingerprint(makeBasePlan({ steps: protoSparse })), null);

  // Also test prototype-inherited sparse array on context.gates.
  const gateProto = Object.create(Array.prototype);
  gateProto[0] = { gateId: 'g1', kind: 'userAction' };
  const sparseGates = [];
  sparseGates.length = 1;
  Object.setPrototypeOf(sparseGates, gateProto);
  assert.equal(evaluatePlanSafetyGuards(makeBasePlan(), { gates: sparseGates }).blocked, true);

  // Proxy array: length read once, element 0 read once, own-descriptor checked once.
  let lengthReads = 0;
  let elemReads = 0;
  let ownDescChecks = 0;
  const backing = [{ taskId: 't1', title: 'Step 1' }];
  const trackedSteps = new Proxy(backing, {
    get(target, prop, receiver) {
      if (prop === 'length') lengthReads += 1;
      if (prop === '0') elemReads += 1;
      return Reflect.get(target, prop, receiver);
    },
    getOwnPropertyDescriptor(target, prop) {
      if (prop === '0') ownDescChecks += 1;
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });
  assert.equal(evaluatePlanSafetyGuards(makeBasePlan({ steps: trackedSteps })).safeForSingleApproval, true);
  assert.equal(lengthReads, 1);
  assert.equal(elemReads, 1);
  assert.equal(ownDescChecks, 1);
});

test('C2-3: flag_off returns early without reading optionsArg.context or deleting valid token', () => {
  const reg = createPlanApprovalRegistry();
  const plan = makeBasePlan();
  assert.equal(reg.recordExplicitApproval(plan).approved, true);

  let contextRead = false;
  const offOpts = {
    enabled: false,
    get context() {
      contextRead = true;
      throw new Error('should not be read when flag is off');
    },
  };
  const v1 = reg.canProceedWithoutSecondConfirm(plan, offOpts);
  assert.deepEqual(v1, { allow: false, mode: 'two_step', reason: 'flag_off', message: null });
  assert.equal(contextRead, false);
  assert.equal(reg.hasToken(plan.planId), true);

  const v2 = reg.consumeApproval(plan, offOpts);
  assert.deepEqual(v2, { allow: false, mode: 'two_step', reason: 'flag_off', message: null });
  assert.equal(contextRead, false);
  assert.equal(reg.hasToken(plan.planId), true);
});
