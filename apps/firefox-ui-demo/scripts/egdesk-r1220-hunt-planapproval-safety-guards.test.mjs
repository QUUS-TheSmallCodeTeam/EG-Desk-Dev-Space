import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computePlanFingerprint,
  createPlanApprovalRegistry,
  evaluatePlanSafetyGuards,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

function makeSafePlan(extra = {}) {
  return {
    planId: 'plan-r1220-1',
    status: 'proposed',
    title: 'Safe plan',
    steps: [
      {
        taskId: 'step-1',
        title: 'Collect notes',
        resumeIn: 'sameThread',
        dependsOn: [],
        gates: [],
      },
    ],
    ...extra,
  };
}

test('recordExplicitApproval fails closed when optionsArg.context getter throws', () => {
  const reg = createPlanApprovalRegistry();
  const plan = makeSafePlan();
  const throwingOptions = {
    get context() {
      throw new Error('policy lookup failed');
    },
  };
  const rec = reg.recordExplicitApproval(plan, throwingOptions);
  assert.equal(rec.ok, false);
  assert.equal(rec.approved, false);
  assert.equal(rec.blocked, true);
  assert.equal(rec.reason, 'invalid_plan');
  assert.equal(rec.token, null);
  assert.equal(reg.hasToken(plan.planId), false);
});

test('nested safety string fields are not shadowed by outer harmless strings and affect fingerprint', () => {
  const shadowedCases = [
    [makeSafePlan({ policy: 'allow', safety: { policy: 'prohibited' } }), 'blocked', 'prohibited'],
    [makeSafePlan({ policy: '', safety: { policy: 'prohibited' } }), 'blocked', 'prohibited'],
    [makeSafePlan({ prohibitionPolicy: 'none', safety: { prohibitionPolicy: 'forbid' } }), 'blocked', 'prohibited'],
    [makeSafePlan({ permission: 'granted', safety: { permission: 'denied' } }), 'blocked', 'permission_denied'],
    [makeSafePlan({ blockedBy: '', safety: { blockedBy: 'p4' } }), 'blocked', 'prohibited'],
    [makeSafePlan({ risk: 'low', safety: { risk: 'critical' } }), 'confirm', 'high_risk'],
    [makeSafePlan({ riskLevel: 'low', safety: { riskLevel: 'high' } }), 'confirm', 'high_risk'],
    [makeSafePlan({ effect: 'read', safety: { effect: 'destructive' } }), 'confirm', 'destructive'],
    [makeSafePlan({ actionClass: 'read', safety: { actionClass: 'payment' } }), 'confirm', 'payment'],
    [makeSafePlan({ consequence: 'none', safety: { consequence: 'external_send' } }), 'confirm', 'external_send'],
    [
      makeSafePlan({
        policy: 'allow',
        safety: { policy: 'allow', safety: { policy: 'prohibited' } },
      }),
      'blocked',
      'prohibited',
    ],
    [
      makeSafePlan({
        steps: [
          {
            taskId: 'step-1',
            title: 'Step',
            risk: 'low',
            safety: { risk: 'destructive' },
          },
        ],
      }),
      'confirm',
      'destructive',
    ],
  ];

  for (const [plan, expectedMode, expectedReason] of shadowedCases) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false, `expected unsafe for ${expectedReason}`);
    assert.equal(guard.reason, expectedReason);
    if (expectedMode === 'blocked') {
      assert.equal(guard.blocked, true);
      assert.equal(guard.requireConfirm, false);
    } else {
      assert.equal(guard.blocked, false);
      assert.equal(guard.requireConfirm, true);
    }
  }

  // Context shadowing must also fail closed.
  const ctxGuard = evaluatePlanSafetyGuards(makeSafePlan(), {
    policy: 'allow',
    safety: { policy: 'prohibited' },
  });
  assert.equal(ctxGuard.blocked, true);
  assert.equal(ctxGuard.reason, 'prohibited');

  // Fingerprint must distinguish nested safety changes even when outer policy string is set.
  const fpAllow = computePlanFingerprint(makeSafePlan({ policy: 'allow', safety: { policy: 'allow' } }));
  const fpForbid = computePlanFingerprint(makeSafePlan({ policy: 'allow', safety: { policy: 'prohibited' } }));
  assert.notEqual(fpAllow, fpForbid);
});

test('nested safety.kind is enforced on plan, step, gate, and context', () => {
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({ safety: { kind: 'prohibition' } })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({
      steps: [{ taskId: 's1', title: 'S', safety: { kind: 'destructive' } }],
    })).reason,
    'destructive',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({
      steps: [{
        taskId: 's1',
        title: 'S',
        gates: [{ gateId: 'g1', kind: 'userAction', safety: { kind: 'prohibition' } }],
      }],
    })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan(), { safety: { kind: 'permission_denied' } }).reason,
    'permission_denied',
  );
});

test('top-level plan.gates is enforced by safety guards and included in fingerprint', () => {
  const prohibitedPlan = makeSafePlan({
    gates: [{ gateId: 'g-p4', kind: 'prohibition' }],
  });
  const g1 = evaluatePlanSafetyGuards(prohibitedPlan);
  assert.equal(g1.blocked, true);
  assert.equal(g1.reason, 'prohibited');

  const destructivePlan = makeSafePlan({
    gates: [{ gateId: 'g-del', kind: 'destructive' }],
  });
  const g2 = evaluatePlanSafetyGuards(destructivePlan);
  assert.equal(g2.requireConfirm, true);
  assert.equal(g2.reason, 'destructive');

  const baseFp = computePlanFingerprint(makeSafePlan());
  const gatedFp = computePlanFingerprint(makeSafePlan({
    gates: [{ gateId: 'g-u1', kind: 'userAction', label: 'Wait for confirmation' }],
  }));
  assert.notEqual(baseFp, gatedFp);
});

test('unicode format characters (Cf) cannot obfuscate safety enums', () => {
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({ policy: 'pro\u00adhibited' })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({ risk: '\u061cdestructive' })).reason,
    'destructive',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeSafePlan({ permission: 'de\u2061nied' })).reason,
    'permission_denied',
  );
});
