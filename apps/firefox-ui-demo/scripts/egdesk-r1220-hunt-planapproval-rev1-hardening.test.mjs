import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computePlanFingerprint,
  evaluatePlanSafetyGuards,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

function makeBasePlan(extra = {}) {
  return {
    planId: 'plan-rev1-hardening',
    status: 'proposed',
    title: 'Hardening test plan',
    steps: [{ taskId: 't1', title: 'Step 1', resumeIn: 'sameThread', dependsOn: [], gates: [] }],
    ...extra,
  };
}

test('deeply nested safety (depth 3+) is enforced and excessive depth fails closed while cyclic safety stays bounded', () => {
  const depth3 = makeBasePlan({
    safety: { safety: { safety: { policy: 'prohibited' } } },
  });
  const g3 = evaluatePlanSafetyGuards(depth3);
  assert.equal(g3.safeForSingleApproval, false);
  assert.equal(g3.blocked, true);
  assert.equal(g3.reason, 'prohibited');

  // Depth exceeding max nesting (e.g. 12 levels) must fail closed instead of ignoring inner safety.
  let deep = { policy: 'prohibited' };
  for (let i = 0; i < 12; i += 1) deep = { safety: deep };
  const gDeep = evaluatePlanSafetyGuards(makeBasePlan({ safety: deep }));
  assert.equal(gDeep.safeForSingleApproval, false);
  assert.equal(gDeep.blocked, true);

  // Cyclic safety object must not stack-overflow and still enforces its own safety flags.
  const cyclic = { prohibited: true };
  cyclic.safety = cyclic;
  const gCyclic = evaluatePlanSafetyGuards(makeBasePlan({ safety: cyclic }));
  assert.equal(gCyclic.blocked, true);
  assert.equal(gCyclic.reason, 'prohibited');

  const safeCyclic = { risk: 'low' };
  safeCyclic.safety = safeCyclic;
  assert.equal(evaluatePlanSafetyGuards(makeBasePlan({ safety: safeCyclic })).safeForSingleApproval, true);
});

test('array-shaped safety fails closed instead of silently bypassing guards', () => {
  for (const plan of [
    makeBasePlan({ safety: [{ prohibited: true }] }),
    makeBasePlan({ steps: [{ taskId: 't1', title: 'S', safety: [{ destructive: true }] }] }),
  ]) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false);
    assert.equal(guard.blocked, true);
    assert.equal(guard.reason, 'invalid_plan');
    assert.equal(computePlanFingerprint(plan), null);
  }

  const ctxGuard = evaluatePlanSafetyGuards(makeBasePlan(), { safety: [{ prohibited: true }] });
  assert.equal(ctxGuard.blocked, true);
  assert.equal(ctxGuard.reason, 'invalid_plan');
});

test('non-Cf invisible filler characters and fullwidth NFKC characters cannot obfuscate safety enums', () => {
  assert.equal(
    evaluatePlanSafetyGuards(makeBasePlan({ policy: 'pro\u034fhibited' })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeBasePlan({ policy: 'pro\u3164hibited' })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeBasePlan({ policy: 'pro\uffa0hibited' })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeBasePlan({ policy: '\uff50\uff52\uff4f\uff48\uff49\uff42\uff49\uff54\uff45\uff44' })).reason,
    'prohibited',
  );
  assert.equal(
    evaluatePlanSafetyGuards(makeBasePlan({ risk: '\uff44\uff45\uff53\uff54\uff52\uff55\uff43\uff54\uff49\uff56\uff45' })).reason,
    'destructive',
  );
});
