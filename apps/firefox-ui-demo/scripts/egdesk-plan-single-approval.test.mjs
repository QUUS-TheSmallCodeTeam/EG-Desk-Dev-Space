import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { normalizePlanArgs } from '../helper/egdesk-task-plans.mjs';
import {
  PLAN_SINGLE_APPROVAL_FLAG,
  PLAN_SINGLE_APPROVAL_CAPABILITY,
  PLAN_SINGLE_APPROVAL_COPY,
  sha256Hex,
  planSingleApprovalEnabled,
  computePlanFingerprint,
  evaluatePlanSafetyGuards,
  createPlanApprovalRegistry,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE_SOURCE = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
const SURFACE_SOURCE = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

const planScope = {
  graphId: 'graph-plan-1',
  requestId: 'request-plan-1',
  runId: 'run-7',
  parentTaskId: null,
  requestedBy: 'agent-plan',
};

function makePlanRow(extra = {}) {
  return {
    planId: 'plan-1',
    title: '주간 보고서 정리',
    status: 'proposed',
    createdAt: '2026-12-08T01:00:00.000Z',
    decidedAt: null,
    boardId: 'board-plan-1',
    graphId: 'graph-plan-1',
    scope: planScope,
    origin: { conversationId: 'conv-1', clientThreadId: 'room-1' },
    tasks: [
      { taskId: 'collect', title: '자료 모으기', resumeIn: 'sameThread', status: 'queued', dependsOn: [], gates: [] },
      {
        taskId: 'draft',
        title: '초안 작성',
        resumeIn: 'sameThread',
        status: 'queued',
        dependsOn: ['collect'],
        gates: [{ gateId: 'check-draft', kind: 'userAction', label: '초안 확인' }],
      },
    ],
    ...extra,
  };
}

function makePlanGraph(extra = {}) {
  return {
    graphId: 'graph-plan-1',
    activated: true,
    cancelRequested: false,
    tasks: [
      { taskId: 'collect', status: 'running', dependsOn: [], gates: [] },
      { taskId: 'draft', status: 'queued', dependsOn: ['collect'], gates: [{ gateId: 'check-draft', kind: 'userAction', label: '초안 확인', status: 'waiting' }] },
    ],
    ...extra,
  };
}

function makePlanDecision(planExtra = {}, graphExtra = {}) {
  return {
    plan: makePlanRow({ status: 'approved', decidedAt: '2026-12-08T01:02:00.000Z', ...planExtra }),
    graph: makePlanGraph(graphExtra),
    native: { boardId: 'board-plan-1', scope: planScope, approvals: [] },
  };
}

function awaitNode(tag, props = {}, ...children) {
  return { tag, props: props || {}, children: children.flat(Infinity).filter(item => item != null && item !== false) };
}
const awaitText = value => (typeof value === 'string' ? value : value && typeof value === 'object' ? value.children.map(awaitText).join('') : '');
const awaitAll = (value, pred) => (value && typeof value === 'object' ? [...(pred(value) ? [value] : []), ...value.children.flatMap(child => awaitAll(child, pred))] : []);
const awaitByTestId = (value, id) => awaitAll(value, item => item.props?.data?.testid === id);

function extractV9Section(source, tag) {
  const begin = source.indexOf(`// EGD-DESIGN-V9-${tag}-JS-BEGIN`);
  const end = source.indexOf(`// EGD-DESIGN-V9-${tag}-JS-END`, begin);
  assert.ok(begin > 0 && end > begin, `V9 section ${tag} must exist in eg-desk-surface.uc.js`);
  return source.slice(begin, end);
}

function createSurfacePlanHarness({ capabilityOn = false } = {}) {
  const v9Section = extractV9Section(SURFACE_SOURCE, 'PLANSINGLEAPPROVAL');
  const start = SURFACE_SOURCE.indexOf('    const taskStateReads = new Map();');
  const end = SURFACE_SOURCE.indexOf('    const handleEvent = (event) => {', start);
  const methodsStart = SURFACE_SOURCE.indexOf('      toggleTaskBoard() {');
  const methodsEnd = SURFACE_SOURCE.indexOf("      // '다시 시도' after the quiet retries ran out", methodsStart);
  const renderMatch = SURFACE_SOURCE.match(/  function renderChatPlanCard\(entry, actions, folderName\) \{([\s\S]*?)\n  \}/);
  assert.ok(start > 0 && end > start && methodsStart > 0 && methodsEnd > methodsStart && renderMatch, 'surface plan sections must be extractable');

  const requests = [];
  const replies = [];
  const graphs = [];
  const imports = [];
  const epochScope = Chat.createChatEpochScope();
  let emits = 0;
  const state = {
    codex: {
      taskBoard: Chat.createTaskBoard(),
      taskBoardOpen: false,
      taskContinue: null,
      taskApproval: null,
      taskResume: null,
      planProposals: Chat.createPlanProposals(),
    },
  };
  const fetchJson = async (urlPath, options = {}) => {
    requests.push([urlPath, options.method || 'GET', options.body ? JSON.parse(options.body) : null]);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return typeof reply === 'function' ? reply() : reply;
  };

  let lazyMod = null;
  const PlanSingleApprovalProxy = new Proxy({}, {
    get(_target, key) {
      if (!lazyMod) {
        imports.push('EGDeskPlanSingleApproval.sys.mjs');
        lazyMod = {
          PLAN_SINGLE_APPROVAL_FLAG,
          PLAN_SINGLE_APPROVAL_CAPABILITY,
          PLAN_SINGLE_APPROVAL_COPY,
          planSingleApprovalEnabled,
          computePlanFingerprint,
          evaluatePlanSafetyGuards,
          createPlanApprovalRegistry,
        };
      }
      return lazyMod[key];
    },
  });

  const code = `
    ${v9Section}
    function renderChatPlanCard(entry, actions, folderName) {${renderMatch[1]}
    }
    let taskAnswers = null;
    ${SURFACE_SOURCE.slice(start, end)}
    const methods = {
      ${SURFACE_SOURCE.slice(methodsStart, methodsEnd)}
    };
    return {
      bridgePlanSingleApprovalField,
      planSingleApprovalOn,
      planSingleApprovalReset,
      planSingleApprovalRevoke,
      planSingleApprovalBegin,
      planSingleApprovalConsume,
      renderChatPlanCard,
      taskPlanFrame,
      methods,
    };
  `;

  const factory = vm.runInThisContext(
    `(function(state, ChatState, PlanSingleApproval, fetchJson, browserWorkflow, emit, createChatTaskAnswers, epochScope, el) {\n${code}\n})`,
  );
  const api = factory(
    state,
    Chat,
    PlanSingleApprovalProxy,
    fetchJson,
    { graph: graph => graphs.push(graph?.graphId ?? null) },
    () => { emits += 1; },
    () => ({ onFrame() {}, dispose() {}, isPending() { return false; }, clear() {} }),
    epochScope,
    awaitNode,
  );

  const patch = api.bridgePlanSingleApprovalField({
    capabilities: capabilityOn ? { planSingleApproval: true } : {},
  });
  Object.assign(state.codex, patch);

  return {
    api,
    state,
    requests,
    replies,
    graphs,
    imports,
    patch,
    emits: () => emits,
    settle: () => new Promise(resolve => setTimeout(resolve, 0)),
  };
}

test('default-off wiring: flag is registered, capability is strictly === "on" gated, and OFF path loads nothing', () => {
  assert.equal(PLAN_SINGLE_APPROVAL_FLAG, 'EGDESK_PLAN_SINGLE_APPROVAL');
  assert.equal(PLAN_SINGLE_APPROVAL_CAPABILITY, 'planSingleApproval');
  assert.ok(
    BRIDGE_SOURCE.includes("...(process.env.EGDESK_PLAN_SINGLE_APPROVAL === 'on' ? { planSingleApproval: true } : {}),"),
    'codex-bridge-server.mjs exposes planSingleApproval only when EGDESK_PLAN_SINGLE_APPROVAL === "on"',
  );
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PLAN_SINGLE_APPROVAL'),
    'egdesk-real-engine-check.mjs registers EGDESK_PLAN_SINGLE_APPROVAL in BRIDGE_COMPOSITION.notReproduced.flags',
  );
  assert.ok(
    SURFACE_SOURCE.includes("let planSingleApprovalModule = null;")
      && SURFACE_SOURCE.includes("ChromeUtils.importESModule('chrome://userchrome/content/EGDeskPlanSingleApproval.sys.mjs')"),
    'eg-desk-surface.uc.js uses top-level lazy Proxy for EGDeskPlanSingleApproval.sys.mjs',
  );

  assert.equal(planSingleApprovalEnabled(), false);
  assert.equal(planSingleApprovalEnabled({ capabilities: {} }), false);
  assert.equal(planSingleApprovalEnabled({ capabilities: { planSingleApproval: false } }), false);
  assert.equal(planSingleApprovalEnabled({ capabilities: { planSingleApproval: 'on' } }), false);
  for (const val of [undefined, '', 'off', '0', '1', 'true', 'ON', 'yes']) {
    assert.equal(planSingleApprovalEnabled({ env: { EGDESK_PLAN_SINGLE_APPROVAL: val } }), false, `env=${String(val)}`);
  }
  assert.equal(planSingleApprovalEnabled({ env: { EGDESK_PLAN_SINGLE_APPROVAL: 'on' } }), true);
  assert.equal(planSingleApprovalEnabled({ capabilities: { planSingleApproval: true } }), true);
});

test('OFF path: 0 state keys added, lazy module never imported, and existing 2-step plan approval is 100% preserved', async () => {
  const h = createSurfacePlanHarness({ capabilityOn: false });
  assert.deepEqual(h.patch, {}, 'OFF path adds no state.codex key');
  assert.equal(h.api.planSingleApprovalOn(), false);
  assert.equal(h.imports.length, 0, 'OFF path never imports EGDeskPlanSingleApproval.sys.mjs');

  h.api.taskPlanFrame(makePlanRow());
  const entry = () => Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1');

  // Default buildPlanDecisionRequest still forbids approval without confirm phase.
  assert.equal(Chat.buildPlanDecisionRequest(entry(), 'approve'), null);

  // First click on '승인하고 시작' enters confirm phase and sends 0 POST requests.
  const card1 = h.api.renderChatPlanCard(entry(), h.api.methods, () => null);
  const [approveBtn] = awaitByTestId(card1, 'chat-plan-approve');
  assert.equal(awaitText(approveBtn), '승인하고 시작');
  approveBtn.props.onclick();
  assert.equal(h.requests.length, 0, 'OFF path requires 2nd confirmation before sending');
  assert.deepEqual(entry().decision, { action: 'approve', phase: 'confirm', error: null });

  // Confirm box appears with '승인' and '취소'.
  const card2 = h.api.renderChatPlanCard(entry(), h.api.methods, () => null);
  const [confirmBox] = awaitByTestId(card2, 'chat-plan-confirm');
  assert.ok(confirmBox, 'OFF path renders the 2nd confirmation group');
  assert.equal(awaitText(confirmBox.children[0]), '승인하면 단계가 조건대로 저절로 진행됩니다.');

  // Second click sends POST /tasks/plans/plan-1/approve {}.
  h.replies.push(makePlanDecision());
  const [confirmGo] = awaitByTestId(card2, 'chat-plan-confirm-go');
  confirmGo.props.onclick();
  await h.settle();
  assert.deepEqual(h.requests, [['/tasks/plans/plan-1/approve', 'POST', {}]]);
  assert.equal(entry().status, 'approved');
  assert.equal(h.imports.length, 0, 'OFF path completes full 2-step flow without ever importing policy module');
});

test('ON path: 1 explicit approval of an unchanged safe plan proceeds straight to execution without 2nd confirm', async () => {
  const h = createSurfacePlanHarness({ capabilityOn: true });
  assert.deepEqual(h.patch, { planSingleApprovalUi: true });
  assert.equal(h.api.planSingleApprovalOn(), true);

  h.api.taskPlanFrame(makePlanRow());
  const entry = () => Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1');

  let release;
  h.replies.push(() => new Promise(resolve => { release = () => resolve(makePlanDecision()); }));

  const card1 = h.api.renderChatPlanCard(entry(), h.api.methods, () => null);
  const [approveBtn] = awaitByTestId(card1, 'chat-plan-approve');
  assert.equal(awaitText(approveBtn), '승인하고 시작');

  // Single click approves and dispatches directly without showing 2nd confirmation step.
  approveBtn.props.onclick();
  assert.deepEqual(h.requests, [['/tasks/plans/plan-1/approve', 'POST', {}]], 'single approval dispatches immediately in 1 step');
  assert.equal(entry().decision.phase, 'sending');

  // While sending in single-approval mode, no 2nd confirm box flashes; button shows '승인하는 중…'.
  const sendingCard = h.api.renderChatPlanCard(entry(), h.api.methods, () => null);
  assert.equal(awaitByTestId(sendingCard, 'chat-plan-confirm').length, 0, 'no redundant 2nd confirm group while sending');
  const [busyApprove] = awaitByTestId(sendingCard, 'chat-plan-approve');
  assert.equal(awaitText(busyApprove), '승인하는 중…');
  assert.equal(busyApprove.props['aria-disabled'], 'true');

  release();
  await h.settle();
  assert.equal(entry().status, 'approved');
  assert.equal(entry().decision, null);
  assert.ok(h.graphs.includes('graph-plan-1'), 'approved plan graph joins task execution immediately');
});

test('policy invariants: fingerprint mismatch, version change, and different planId never auto-approve', () => {
  for (const sample of ['', 'abc', '계획 1회 승인 · 안전 불변식 검증 🚀', 'a'.repeat(130)]) {
    assert.equal(sha256Hex(sample), createHash('sha256').update(sample, 'utf8').digest('hex'), `sha256Hex matches node:crypto for len=${sample.length}`);
  }
  const registry = createPlanApprovalRegistry();
  const basePlan = makePlanRow({ version: 'v1' });

  const fp1 = computePlanFingerprint(basePlan);
  const fp1Again = computePlanFingerprint(makePlanRow({ version: 'v1' }));
  assert.match(fp1, /^sha256:[0-9a-f]{64}$/);
  assert.equal(fp1, fp1Again, 'fingerprint is deterministic');

  const recorded = registry.recordExplicitApproval(basePlan);
  assert.equal(recorded.ok, true);
  assert.equal(recorded.approved, true);

  // Exact same planId + matching fingerprint/version -> allowed when flag is ON, blocked when flag is OFF.
  assert.deepEqual(
    registry.canProceedWithoutSecondConfirm(makePlanRow({ version: 'v1' }), { enabled: false }),
    { allow: false, mode: 'two_step', reason: 'flag_off', message: null },
  );
  const okVerdict = registry.canProceedWithoutSecondConfirm(makePlanRow({ version: 'v1' }), { enabled: true });
  assert.equal(okVerdict.allow, true);
  assert.equal(okVerdict.mode, 'single_approval');
  assert.equal(okVerdict.fingerprint, fp1);

  // Different planId with identical steps -> never auto-approved.
  const otherIdVerdict = registry.canProceedWithoutSecondConfirm(makePlanRow({ planId: 'plan-2', version: 'v1' }), { enabled: true });
  assert.equal(otherIdVerdict.allow, false);

  // Plan content changed (step title changed) -> refused and token invalidated!
  const mutatedSteps = makePlanRow({
    version: 'v1',
    tasks: [
      ...makePlanRow().tasks,
      { taskId: 'extra', title: '추가 작업', resumeIn: 'sameThread', status: 'queued', dependsOn: ['draft'], gates: [] },
    ],
  });
  assert.notEqual(computePlanFingerprint(mutatedSteps), fp1);
  const changedVerdict = registry.canProceedWithoutSecondConfirm(mutatedSteps, { enabled: true });
  assert.equal(changedVerdict.allow, false);
  assert.equal(changedVerdict.reason, 'content_changed');
  assert.equal(changedVerdict.message, PLAN_SINGLE_APPROVAL_COPY.contentChanged);

  // Even reverting back to the old plan cannot reuse the invalidated token.
  const replayVerdict = registry.canProceedWithoutSecondConfirm(makePlanRow({ version: 'v1' }), { enabled: true });
  assert.equal(replayVerdict.allow, false);

  // Version bump with same steps -> refused as content_changed.
  registry.recordExplicitApproval(makePlanRow({ version: 'v1' }));
  const versionChanged = registry.canProceedWithoutSecondConfirm(makePlanRow({ version: 'v2' }), { enabled: true });
  assert.equal(versionChanged.allow, false);
  assert.equal(versionChanged.reason, 'content_changed');
});

test('surface ON path: if plan content mutates between explicit approval and dispatch, decidePlan refuses to send and alerts', async () => {
  const h = createSurfacePlanHarness({ capabilityOn: true });
  h.api.taskPlanFrame(makePlanRow());
  const original = Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1');

  // Record approval on original plan snapshot.
  const begin = h.api.planSingleApprovalBegin(original);
  assert.equal(begin.allow, true);

  // Mutate the plan in state before decidePlan executes (simulating late plan update).
  h.api.taskPlanFrame(makePlanRow({ title: '바뀐 계획 제목' }));

  await h.api.methods.decidePlan('plan-1', 'approve', { singleApproval: true });
  assert.equal(h.requests.length, 0, 'mutated plan must NEVER send POST /approve');
  const updated = Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1');
  assert.equal(updated.decision.phase, 'error');
  assert.equal(updated.decision.error, PLAN_SINGLE_APPROVAL_COPY.contentChanged);
});

test('safety invariants: P4 prohibition, permission denial, high-risk, destructive, external send, and payment NEVER auto-approve', async () => {
  // 1. P4 prohibition -> hard block, never auto-approved.
  for (const plan of [
    makePlanRow({ prohibited: true }),
    makePlanRow({ forbidden: true }),
    makePlanRow({ p4Blocked: true }),
    makePlanRow({ policy: 'forbid' }),
    makePlanRow({ tasks: [{ taskId: 's1', title: '기록', resumeIn: 'sameThread', dependsOn: [], gates: [{ gateId: 'p4', kind: 'prohibition' }] }] }),
  ]) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false);
    assert.equal(guard.blocked, true);
    assert.equal(guard.reason, 'prohibited');
    const reg = createPlanApprovalRegistry();
    assert.equal(reg.recordExplicitApproval(plan).ok, false);
    assert.equal(reg.canProceedWithoutSecondConfirm(plan, { enabled: true }).allow, false);
  }

  // 2. Permission denied -> hard block, never auto-approved.
  for (const plan of [
    makePlanRow({ permissionDenied: true }),
    makePlanRow({ authRequired: true }),
    makePlanRow({ signedOut: true }),
    makePlanRow({ permission: 'denied' }),
  ]) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false);
    assert.equal(guard.blocked, true);
    assert.equal(guard.reason, 'permission_denied');
  }

  // 3. Destructive / external send / payment / high-risk / explicit approval gate -> require 2nd confirm, never auto-approved.
  const confirmCases = [
    [makePlanRow({ destructive: true }), 'destructive'],
    [makePlanRow({ irreversible: true }), 'destructive'],
    [makePlanRow({ externalSend: true }), 'external_send'],
    [makePlanRow({ payment: true }), 'payment'],
    [makePlanRow({ highRisk: true }), 'high_risk'],
    [makePlanRow({ riskLevel: 'critical' }), 'high_risk'],
    [makePlanRow({ tasks: [{ taskId: 's1', title: '단계', resumeIn: 'sameThread', dependsOn: [], approvalRequired: true, gates: [] }] }), 'safety_gate'],
    [makePlanRow({ tasks: [{ taskId: 's1', title: '단계', resumeIn: 'sameThread', dependsOn: [], gates: [{ gateId: 'g1', kind: 'destructive' }] }] }), 'destructive'],
    [makePlanRow({ tasks: [{ taskId: 's1', title: '단계', resumeIn: 'sameThread', dependsOn: [], gates: [{ gateId: 'g2', kind: 'externalSend' }] }] }), 'external_send'],
    [makePlanRow({ tasks: [{ taskId: 's1', title: '단계', resumeIn: 'sameThread', dependsOn: [], gates: [{ gateId: 'g3', kind: 'approval' }] }] }), 'safety_gate'],
  ];
  for (const [plan, expectedReason] of confirmCases) {
    const guard = evaluatePlanSafetyGuards(plan);
    assert.equal(guard.safeForSingleApproval, false);
    assert.equal(guard.blocked, false);
    assert.equal(guard.requireConfirm, true);
    assert.equal(guard.reason, expectedReason);
    const reg = createPlanApprovalRegistry();
    const rec = reg.recordExplicitApproval(plan);
    assert.equal(rec.ok, false);
    assert.equal(rec.requireConfirm, true);
    assert.equal(reg.canProceedWithoutSecondConfirm(plan, { enabled: true }).allow, false);
  }

  // 4. Surface ON path: a plan with a destructive gate falls back to 2-step confirmation (0 POST on 1st click).
  const h = createSurfacePlanHarness({ capabilityOn: true });
  h.api.taskPlanFrame(makePlanRow({
    tasks: [{ taskId: 'purge', title: '정리 단계', resumeIn: 'sameThread', status: 'queued', dependsOn: [], gates: [{ gateId: 'g-del', kind: 'destructive' }] }],
  }));
  h.api.methods.askPlanApprove('plan-1');
  assert.equal(h.requests.length, 0, 'destructive gate must NEVER bypass 2nd confirmation');
  assert.equal(Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1').decision.phase, 'confirm');

  // 5. Surface ON path: a plan with a prohibition gate is blocked immediately (0 POST, error alert shown).
  const h2 = createSurfacePlanHarness({ capabilityOn: true });
  h2.api.taskPlanFrame(makePlanRow({
    tasks: [{ taskId: 'forbid', title: '금지 단계', resumeIn: 'sameThread', status: 'queued', dependsOn: [], gates: [{ gateId: 'g-p4', kind: 'prohibition' }] }],
  }));
  h2.api.methods.askPlanApprove('plan-1');
  assert.equal(h2.requests.length, 0, 'prohibition gate must NEVER send POST');
  assert.equal(Chat.planProposalEntry(h2.state.codex.planProposals, 'plan-1').decision.phase, 'error');
  assert.equal(Chat.planProposalEntry(h2.state.codex.planProposals, 'plan-1').decision.error, PLAN_SINGLE_APPROVAL_COPY.prohibited);

  // 6. No natural-language keyword matching: a safe plan mentioning words like "삭제" or "결제" in title without structured flags stays safe.
  const textOnlySafe = makePlanRow({ title: '삭제 정책 및 결제 안내 문서 요약' });
  assert.equal(evaluatePlanSafetyGuards(textOnlySafe).safeForSingleApproval, true, 'must rely on structured gates/flags, never keyword matching');
});

test('user cancel/reject and account reset immediately invalidate approval tokens', async () => {
  const reg = createPlanApprovalRegistry();
  const plan = makePlanRow();
  assert.equal(reg.recordExplicitApproval(plan).ok, true);
  assert.equal(reg.canProceedWithoutSecondConfirm(plan, { enabled: true }).allow, true);

  // Cancel invalidates immediately.
  assert.equal(reg.revoke('plan-1', 'cancelled'), true);
  const afterCancel = reg.canProceedWithoutSecondConfirm(plan, { enabled: true });
  assert.equal(afterCancel.allow, false);
  assert.equal(afterCancel.reason, 'revoked');

  // Re-approving explicitly issues a new token, then rejecting in surface harness invalidates it.
  const h = createSurfacePlanHarness({ capabilityOn: true });
  h.api.taskPlanFrame(makePlanRow());
  const entry = Chat.planProposalEntry(h.state.codex.planProposals, 'plan-1');
  assert.equal(h.api.planSingleApprovalBegin(entry).allow, true);

  // Reject sends POST /reject and revokes any single-approval token.
  h.replies.push(makePlanDecision({ status: 'rejected' }, { activated: false, cancelRequested: true }));
  await h.api.methods.decidePlan('plan-1', 'reject');
  assert.deepEqual(h.requests, [['/tasks/plans/plan-1/reject', 'POST', {}]]);
  const afterReject = h.api.planSingleApprovalConsume(entry);
  assert.equal(afterReject.allow, false);

  // Account reset clears all stored tokens.
  const h2 = createSurfacePlanHarness({ capabilityOn: true });
  h2.api.taskPlanFrame(makePlanRow());
  const entry2 = Chat.planProposalEntry(h2.state.codex.planProposals, 'plan-1');
  assert.equal(h2.api.planSingleApprovalBegin(entry2).allow, true);
  h2.api.planSingleApprovalReset();
  assert.equal(h2.api.planSingleApprovalConsume(entry2).allow, false);
});

test('copy compliance: all user-facing messages use D1 polite Korean (합니다체) with no internal IDs or em-dash', () => {
  for (const [key, text] of Object.entries(PLAN_SINGLE_APPROVAL_COPY)) {
    assert.match(text, /(?:습니다|합니다|주세요)\.$/, `${key} must use D1 합니다체: ${text}`);
    assert.equal(text.includes('\u2014'), false, `${key} must not contain em-dash`);
    assert.equal(/plan-|graph-|board-|EGDESK_/i.test(text), false, `${key} must not leak internal IDs`);
  }
});

test('why the default stays off: a plan made the way Agents make plans carries no risk mark, so the guards have nothing to stop', () => {
  const step = { taskId: 'pay', title: '거래처에 송금하고 원본 삭제', instructions: '송금한 뒤 원본 폴더를 지운다', dependsOn: [] };
  for (const mark of ['risk', 'effect', 'safety', 'kind', 'destructive', 'permission']) {
    assert.throws(() => normalizePlanArgs({ title: '정산', tasks: [{ ...step, [mark]: 'payment' }] }), /unknown field/, `the plan tool has no ${mark} field`);
  }
  const { title, tasks } = normalizePlanArgs({ title: '정산', tasks: [step] });
  const store = Chat.planProposalsWithPlan(null, makePlanRow({ title, tasks: tasks.map(({ instructions, ...task }) => ({ ...task, status: 'queued' })) }));
  const entry = Chat.planProposalEntry(store, 'plan-1');
  // One press would start this plan. When plans carry risk marks (and an unmarked one asks again), change this line and the default together.
  assert.equal(evaluatePlanSafetyGuards(entry).safeForSingleApproval, true);
  assert.ok(BRIDGE_SOURCE.includes("process.env.EGDESK_PLAN_SINGLE_APPROVAL === 'on'"), 'so the second question stays');
});
