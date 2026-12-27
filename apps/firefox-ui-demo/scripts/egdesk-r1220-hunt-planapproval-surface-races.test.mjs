import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import {
  PLAN_SINGLE_APPROVAL_FLAG,
  PLAN_SINGLE_APPROVAL_CAPABILITY,
  PLAN_SINGLE_APPROVAL_COPY,
  planSingleApprovalEnabled,
  computePlanFingerprint,
  evaluatePlanSafetyGuards,
  createPlanApprovalRegistry,
} from '../overlay/resources/EGDeskPlanSingleApproval.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SURFACE_SOURCE = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

const planScope = {
  graphId: 'graph-race-1',
  requestId: 'request-race-1',
  runId: 'run-race-1',
  parentTaskId: null,
  requestedBy: 'agent-plan',
};

function makePlanRow(extra = {}) {
  return {
    planId: 'plan-race-1',
    title: 'Weekly summary',
    status: 'proposed',
    createdAt: '2026-12-20T01:00:00.000Z',
    decidedAt: null,
    boardId: 'board-race-1',
    graphId: 'graph-race-1',
    scope: planScope,
    origin: { conversationId: 'conv-race-1', clientThreadId: 'room-race-1' },
    tasks: [
      { taskId: 'collect', title: 'Collect notes', resumeIn: 'sameThread', status: 'queued', dependsOn: [], gates: [] },
    ],
    ...extra,
  };
}

function makePlanDecision(planExtra = {}) {
  return {
    plan: makePlanRow({ status: 'approved', decidedAt: '2026-12-20T01:02:00.000Z', ...planExtra }),
    graph: { graphId: 'graph-race-1', activated: true, cancelRequested: false, tasks: [{ taskId: 'collect', status: 'running', dependsOn: [], gates: [] }] },
    native: { boardId: 'board-race-1', scope: planScope, approvals: [] },
  };
}

function createSurfaceHarness({ capabilityOn = true } = {}) {
  const begin = SURFACE_SOURCE.indexOf('// EGD-DESIGN-V9-PLANSINGLEAPPROVAL-JS-BEGIN');
  const endTag = SURFACE_SOURCE.indexOf('// EGD-DESIGN-V9-PLANSINGLEAPPROVAL-JS-END', begin);
  const v9Section = SURFACE_SOURCE.slice(begin, endTag);
  const start = SURFACE_SOURCE.indexOf('    const taskStateReads = new Map();');
  const end = SURFACE_SOURCE.indexOf('    const handleEvent = (event) => {', start);
  const methodsStart = SURFACE_SOURCE.indexOf('      toggleTaskBoard() {');
  const methodsEnd = SURFACE_SOURCE.indexOf("      // '다시 시도' after the quiet retries ran out", methodsStart);
  assert.ok(begin > 0 && endTag > begin && start > 0 && end > start && methodsStart > 0 && methodsEnd > methodsStart);

  const requests = [];
  const replies = [];
  const imports = [];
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
      taskPlanFrame,
      methods,
    };
  `;

  const factory = vm.runInThisContext(
    `(function(state, ChatState, PlanSingleApproval, fetchJson, browserWorkflow, emit, createChatTaskAnswers, epochScope) {\n${code}\n})`,
  );
  const api = factory(
    state,
    Chat,
    PlanSingleApprovalProxy,
    fetchJson,
    { graph() {} },
    () => {},
    () => ({ onFrame() {}, dispose() {}, isPending() { return false; }, clear() {} }),
    Chat.createChatEpochScope(),
  );

  Object.assign(state.codex, api.bridgePlanSingleApprovalField({
    capabilities: capabilityOn ? { planSingleApproval: true } : {},
  }));

  return {
    api,
    state,
    requests,
    replies,
    imports,
    settle: () => new Promise(resolve => setTimeout(resolve, 0)),
  };
}

test('disabling planSingleApproval clears stale tokens and revoke while OFF never leaves token reusable after re-enable', () => {
  const h = createSurfaceHarness({ capabilityOn: true });
  h.api.taskPlanFrame(makePlanRow());
  const entry = Chat.planProposalEntry(h.state.codex.planProposals, 'plan-race-1');

  // Approve while ON.
  assert.equal(h.api.planSingleApprovalBegin(entry).allow, true);

  // Bridge toggles capability OFF.
  Object.assign(h.state.codex, h.api.bridgePlanSingleApprovalField({ capabilities: {} }));
  assert.equal(h.api.planSingleApprovalOn(), false);

  // User cancels while OFF (must still revoke if registry exists).
  h.api.planSingleApprovalRevoke('plan-race-1', 'cancelled');

  // Bridge toggles capability back ON.
  Object.assign(h.state.codex, h.api.bridgePlanSingleApprovalField({ capabilities: { planSingleApproval: true } }));
  assert.equal(h.api.planSingleApprovalOn(), true);

  // Stale token from before OFF toggle must NOT be reusable.
  const verdict = h.api.planSingleApprovalConsume(entry);
  assert.equal(verdict.allow, false);
});

test('OFF path never imports module even when bridgePlanSingleApprovalField(false) and planSingleApprovalRevoke run', () => {
  const h = createSurfaceHarness({ capabilityOn: false });
  Object.assign(h.state.codex, h.api.bridgePlanSingleApprovalField({ capabilities: {} }));
  assert.equal(h.api.planSingleApprovalRevoke('plan-race-1', 'cancelled'), false);
  assert.equal(h.imports.length, 0);
});

test('duplicate decidePlan(singleApproval) while request is in flight never overwrites sending state or allows duplicate POST', async () => {
  const h = createSurfaceHarness({ capabilityOn: true });
  h.api.taskPlanFrame(makePlanRow());
  const entry = () => Chat.planProposalEntry(h.state.codex.planProposals, 'plan-race-1');

  let release;
  h.replies.push(() => new Promise(resolve => { release = () => resolve(makePlanDecision()); }));

  // First explicit approval starts POST /approve and enters phase=sending.
  h.api.methods.askPlanApprove('plan-race-1');
  assert.equal(h.requests.length, 1);
  assert.equal(entry().decision.phase, 'sending');

  // Duplicate decidePlan call while first POST is still in flight must NOT overwrite phase=sending to phase=confirm.
  await h.api.methods.decidePlan('plan-race-1', 'approve', { singleApproval: true });
  assert.equal(entry().decision.phase, 'sending');

  // Even a follow-up 2-step decidePlan('approve') must NOT fire a duplicate POST while in flight.
  await h.api.methods.decidePlan('plan-race-1', 'approve');
  assert.equal(h.requests.length, 1);

  release();
  await h.settle();
  assert.equal(entry().status, 'approved');
  assert.equal(entry().decision, null);

  // A late stale decidePlan(singleApproval) on an already-approved plan must NOT attach an error decision.
  await h.api.methods.decidePlan('plan-race-1', 'approve', { singleApproval: true });
  assert.equal(entry().decision, null);
  assert.equal(h.requests.length, 1);
});
