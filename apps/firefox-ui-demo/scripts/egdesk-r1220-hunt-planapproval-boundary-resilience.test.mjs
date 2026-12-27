import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computePlanFingerprint,
  createPlanApprovalRegistry,
  evaluatePlanSafetyGuards,
  planSingleApprovalEnabled,
  planVersionOf,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

function makeSafePlan(extra = {}) {
  return {
    planId: 'plan-r1220-2',
    status: 'proposed',
    title: 'Boundary test plan',
    steps: [{ taskId: 't1', title: 'Step 1', resumeIn: 'sameThread', dependsOn: [], gates: [] }],
    ...extra,
  };
}

test('sparse arrays in plan or context fail closed without throwing or hanging', () => {
  const sparseSteps = [];
  sparseSteps[1] = { taskId: 't1', title: 'ok', prohibited: true };

  const sparseTasks = [];
  sparseTasks[1] = { taskId: 't1', title: 'ok' };

  const hugeSparse = [];
  hugeSparse[1e8] = { taskId: 't1', title: 'ok' };

  const sparseGates = [];
  sparseGates[1] = { gateId: 'g1', kind: 'prohibition' };

  const sparseOptions = [];
  sparseOptions[1] = { id: 'opt1', label: 'A' };

  for (const plan of [
    makeSafePlan({ steps: sparseSteps }),
    { planId: 'plan-r1220-2', status: 'proposed', tasks: sparseTasks },
    makeSafePlan({ steps: hugeSparse }),
    makeSafePlan({ gates: sparseGates }),
    makeSafePlan({ safetyGates: sparseGates }),
    makeSafePlan({ steps: [{ taskId: 't1', title: 'ok', gates: sparseGates }] }),
    makeSafePlan({ steps: [{ taskId: 't1', title: 'ok', dependsOn: (() => { const a = []; a[1] = 't0'; return a; })() }] }),
    makeSafePlan({ steps: [{ taskId: 't1', title: 'ok', gates: [{ gateId: 'g1', kind: 'userAction', response: { kind: 'choice', options: sparseOptions } }] }] }),
  ]) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false);
    assert.equal(guard.blocked, true);
    assert.equal(guard.reason, 'invalid_plan');
    assert.equal(computePlanFingerprint(plan), null);
  }

  const ctxGuard = evaluatePlanSafetyGuards(makeSafePlan(), { gates: sparseGates });
  assert.equal(ctxGuard.blocked, true);
  assert.equal(ctxGuard.reason, 'invalid_plan');
});

test('revoked Proxy passed as plan, context, or optionsArg fails closed without throwing', () => {
  const { proxy: revokedPlan, revoke: revokePlan } = Proxy.revocable(makeSafePlan(), {});
  revokePlan();

  const { proxy: revokedCtx, revoke: revokeCtx } = Proxy.revocable({}, {});
  revokeCtx();

  const { proxy: revokedOpts, revoke: revokeOpts } = Proxy.revocable({}, {});
  revokeOpts();

  assert.equal(evaluatePlanSafetyGuards(revokedPlan).blocked, true);
  assert.equal(computePlanFingerprint(revokedPlan), null);
  assert.equal(evaluatePlanSafetyGuards(makeSafePlan(), revokedCtx).blocked, true);

  const reg = createPlanApprovalRegistry();
  assert.equal(reg.recordExplicitApproval(revokedPlan).blocked, true);
  assert.equal(reg.recordExplicitApproval(makeSafePlan(), revokedOpts).blocked, true);
  assert.equal(reg.canProceedWithoutSecondConfirm(revokedPlan, { enabled: true }).allow, false);
  assert.equal(reg.consumeApproval(revokedPlan, { enabled: true }).allow, false);
});

test('single-read TOCTOU guarantee holds across plan, step, gate, origin, and scope fields', () => {
  let titleReads = 0;
  let ownerReads = 0;
  let cwdReads = 0;
  let boardIdReads = 0;
  let originConvReads = 0;
  let scopeReqReads = 0;
  let taskIdReads = 0;
  let stepTitleReads = 0;
  let exitCodeReads = 0;
  let timeoutReads = 0;
  let respKindReads = 0;
  let respOptIdReads = 0;

  const plan = {
    planId: 'plan-toctou-all',
    status: 'proposed',
    get title() { titleReads += 1; return 'Title'; },
    get owner() { ownerReads += 1; return 'owner-1'; },
    get cwd() { cwdReads += 1; return '/tmp/w'; },
    get boardId() { boardIdReads += 1; return 'board-1'; },
    origin: {
      get conversationId() { originConvReads += 1; return 'conv-1'; },
    },
    scope: {
      get requestId() { scopeReqReads += 1; return 'req-1'; },
    },
    steps: [
      {
        get taskId() { taskIdReads += 1; return 'step-1'; },
        get title() { stepTitleReads += 1; return 'Step 1'; },
        gates: [
          {
            gateId: 'g1',
            kind: 'userAction',
            get exitCode() { exitCodeReads += 1; return 0; },
            get timeoutMs() { timeoutReads += 1; return 5000; },
            response: {
              get kind() { respKindReads += 1; return 'choice'; },
              options: [{ get id() { respOptIdReads += 1; return 'a'; }, label: 'A' }],
            },
          },
        ],
      },
    ],
  };

  assert.equal(evaluatePlanSafetyGuards(plan).safeForSingleApproval, true);
  assert.equal(titleReads, 1);
  assert.equal(ownerReads, 1);
  assert.equal(cwdReads, 1);
  assert.equal(boardIdReads, 1);
  assert.equal(originConvReads, 1);
  assert.equal(scopeReqReads, 1);
  assert.equal(taskIdReads, 1);
  assert.equal(stepTitleReads, 1);
  assert.equal(exitCodeReads, 1);
  assert.equal(timeoutReads, 1);
  assert.equal(respKindReads, 1);
  assert.equal(respOptIdReads, 1);
});

test('corrupt or throwing plan/options invalidates pre-existing token for same planId', () => {
  const reg = createPlanApprovalRegistry();
  const safe = makeSafePlan();

  // Case 1: throwing steps getter on canProceedWithoutSecondConfirm
  assert.equal(reg.recordExplicitApproval(safe).approved, true);
  assert.equal(reg.hasToken(safe.planId), true);
  const corruptPlan = {
    planId: safe.planId,
    status: 'proposed',
    get steps() {
      throw new Error('corrupt');
    },
  };
  const v1 = reg.canProceedWithoutSecondConfirm(corruptPlan, { enabled: true });
  assert.equal(v1.allow, false);
  assert.equal(v1.mode, 'blocked');
  assert.equal(reg.hasToken(safe.planId), false);
  assert.equal(reg.canProceedWithoutSecondConfirm(safe, { enabled: true }).allow, false);

  // Case 2: throwing optionsArg on recordExplicitApproval invalidates existing token
  assert.equal(reg.recordExplicitApproval(safe).approved, true);
  const throwingOpts = { get context() { throw new Error('ctx fail'); } };
  const rec = reg.recordExplicitApproval(safe, throwingOpts);
  assert.equal(rec.ok, false);
  assert.equal(reg.hasToken(safe.planId), false);

  // Case 3: throwing plan on consumeApproval invalidates existing token
  assert.equal(reg.recordExplicitApproval(safe).approved, true);
  const v2 = reg.consumeApproval(corruptPlan, { enabled: true });
  assert.equal(v2.allow, false);
  assert.equal(reg.hasToken(safe.planId), false);
});

test('revoke rejects invalid planIds and does not pollute or evict revoked entries', () => {
  const reg = createPlanApprovalRegistry();
  assert.equal(reg.revoke('__proto__'), false);
  assert.equal(reg.revoke('   '), false);
  assert.equal(reg.revoke('not-a-plan'), false);
  assert.equal(reg.revoke('plan-valid-1'), true);

  // Flooding revoke with invalid IDs must not evict a genuinely revoked planId.
  for (let i = 0; i < 2100; i += 1) {
    assert.equal(reg.revoke(`invalid-${i}`), false);
  }
  const check = reg.canProceedWithoutSecondConfirm(makeSafePlan({ planId: 'plan-valid-1' }), { enabled: true });
  assert.equal(check.allow, false);
  assert.equal(check.reason, 'revoked');
});

test('planSingleApprovalEnabled rejects prototype-inherited capabilities/env and throwing getters', () => {
  assert.equal(planSingleApprovalEnabled(Object.create({ capabilities: { planSingleApproval: true } })), false);
  assert.equal(planSingleApprovalEnabled(Object.create({ env: { EGDESK_PLAN_SINGLE_APPROVAL: 'on' } })), false);
  assert.equal(planSingleApprovalEnabled({ get capabilities() { throw new Error('boom'); } }), false);
  assert.equal(planSingleApprovalEnabled({ get env() { throw new Error('boom'); } }), false);
  const { proxy, revoke } = Proxy.revocable({ planSingleApproval: true }, {});
  revoke();
  assert.equal(planSingleApprovalEnabled(proxy), false);
});

test('planVersionOf reads once, rejects arrays, and returns null on throwing getters', () => {
  let reads = 0;
  const plan = { get version() { reads += 1; return 'v1'; } };
  assert.equal(planVersionOf(plan), 'v1');
  assert.equal(reads, 1);

  assert.equal(planVersionOf(['v1']), null);
  assert.equal(planVersionOf({ get version() { throw new Error('boom'); } }), null);
  const { proxy, revoke } = Proxy.revocable({ version: 'v1' }, {});
  revoke();
  assert.equal(planVersionOf(proxy), null);
});

test('createPlanApprovalRegistry survives throwing options.now getter or function', () => {
  const reg1 = createPlanApprovalRegistry({ get now() { throw new Error('getter fail'); } });
  assert.equal(reg1.recordExplicitApproval(makeSafePlan()).approved, true);

  const reg2 = createPlanApprovalRegistry({ now() { throw new Error('clock fail'); } });
  const rec = reg2.recordExplicitApproval(makeSafePlan());
  assert.equal(rec.approved, true);
  assert.equal(Number.isFinite(rec.token.approvedAt), true);
  assert.equal(reg2.revoke('plan-r1220-2'), true);
});
