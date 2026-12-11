import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  resolveBoardLeadAgent,
  resolveBoardSwitchAgentContinuity,
} from '../overlay/resources/EGDeskBoardAgents.sys.mjs';
import {
  formatVisualBriefChatPointer,
  shouldAutoPresentVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import {
  buildSurplusSandboxLintPlan,
  evaluateResourceUtilization,
} from '../helper/resource-utilization.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

test('Philosophy #9: Board A -> Board B with same lead Agent unifies Side-Space chat & memory; different Agent isolates Board A thread & blocks cross-board peeking', () => {
  const boardA = {
    boardId: 'board-sales',
    source: { agenda: { id: 'board-sales', agents: [{ profileId: 'agent-alpha', scope: 'board' }] } },
  };
  const boardB = {
    boardId: 'board-ops',
    source: { agenda: { id: 'board-ops', agents: [{ profileId: 'agent-alpha', scope: 'tree' }] } },
  };
  const boardC = {
    boardId: 'board-finance',
    source: { agenda: { id: 'board-finance', agents: [{ profileId: 'agent-beta', scope: 'board' }] } },
  };
  const boardEmpty = {
    boardId: 'board-scratch',
    source: { agenda: { id: 'board-scratch', agents: [] } },
  };

  assert.deepEqual(resolveBoardLeadAgent(boardA), { profileId: 'agent-alpha', scope: 'board' });
  assert.equal(resolveBoardLeadAgent(boardEmpty), null);

  // Same Agent: unified Side-Space chat & memory
  const unified = resolveBoardSwitchAgentContinuity({ fromBoard: boardA, toBoard: boardB });
  assert.equal(unified.continuity, 'unified-agent');
  assert.equal(unified.activeAgentId, 'agent-alpha');
  assert.equal(unified.keepSideSpaceChat, true);
  assert.equal(unified.keepMemoryScope, true);
  assert.equal(unified.isolatePreviousBoardThread, false);
  assert.equal(unified.crossBoardPeekBlocked, false);
  assert.equal(unified.aclBoardScope, 'tree');

  // Different Agent: isolate Board A thread on A, transition POV/ACL to B, block cross-board peeking
  const switched = resolveBoardSwitchAgentContinuity({ fromBoard: boardA, toBoard: boardC });
  assert.equal(switched.continuity, 'switch-agent-pov');
  assert.equal(switched.activeAgentId, 'agent-beta');
  assert.equal(switched.keepSideSpaceChat, false);
  assert.equal(switched.keepMemoryScope, false);
  assert.equal(switched.isolatePreviousBoardThread, true);
  assert.equal(switched.previousBoardThreadRetainedOn, 'board-sales');
  assert.equal(switched.crossBoardPeekBlocked, true);

  // Empty target board from a board-scoped thread detaches old board thread cleanly
  const detached = resolveBoardSwitchAgentContinuity({
    fromBoard: boardA,
    toBoard: boardEmpty,
    currentAgentId: 'agent-alpha',
    currentThreadScope: 'board',
  });
  assert.equal(detached.continuity, 'detach-board-thread');
  assert.equal(detached.isolatePreviousBoardThread, true);
  assert.equal(detached.previousBoardThreadRetainedOn, 'board-sales');
});

test('Philosophy #12: <= 3 simple lines stay in Chat; comparisons, flows, multi-card/file explanations proactively route to Canvas Visual Brief with 1-line Chat pointer', () => {
  const shortReply = shouldAutoPresentVisualBrief({
    text: '테스트 12건 모두 통과했습니다.\n원격 브랜치에도 푸시 완료했습니다.',
  });
  assert.equal(shortReply.route, 'chat-only');
  assert.equal(shortReply.reason, 'short-simple-reply');
  assert.equal(shortReply.lineCount, 2);
  assert.equal(shortReply.chatPointerLine, null);

  const comparison = shouldAutoPresentVisualBrief({
    title: '방안 A vs 방안 B 비교',
    hasComparison: true,
    text: '방안 A는 투어 복원, 방안 B는 종료입니다.',
  });
  assert.equal(comparison.route, 'visual-brief');
  assert.equal(comparison.reason, 'comparison');
  assert.match(comparison.chatPointerLine, /캔버스에 시각 브리프를 열었습니다: 방안 A vs 방안 B 비교/);

  const multiCard = shouldAutoPresentVisualBrief({
    title: '보드 연결 구조',
    cardCount: 3,
    text: '세 카드가 연결되어 있습니다.',
  });
  assert.equal(multiCard.route, 'visual-brief');
  assert.equal(multiCard.reason, 'multi-card');

  const flowChain = shouldAutoPresentVisualBrief({
    text: '수집 -> 분류 -> 격리 검증 -> 보고',
  });
  assert.equal(flowChain.route, 'visual-brief');
  assert.equal(flowChain.reason, 'causal-flow');

  const pointer = formatVisualBriefChatPointer({ title: '아키텍처 요약', blockCount: 4 });
  assert.equal(pointer, '캔버스에 시각 브리프를 열었습니다: 아키텍처 요약 (4개 시각 블록)');
});

test('Philosophy #8: expiring surplus quota on idle host produces sandbox-only lint/sim/draft plan; busy host or paid-credit pressure stays quiet', () => {
  const nowMs = Date.UTC(2026, 11, 12, 2, 0, 0);
  const surplusEval = evaluateResourceUtilization({
    telemetry: { cpuPct: 18, memUsedRatio: 0.42, diskFreeGb: 40, onAcPower: true, userForegroundActive: false, activeWorkers: 0 },
    quotas: [{
      engineId: 'codex-weekly',
      label: 'Weekly Sub',
      usedRatio: 0.15,
      perishable: true,
      isPaidCredit: false,
      windowStartMs: nowMs - 6 * 24 * 3600 * 1000,
      resetsAtMs: nowMs + 12 * 3600 * 1000,
    }],
    backlog: { openQuestions: 2, nearDuplicateTopics: 1 },
    policy: { autonomy: 'auto-draft', maxWorkers: 4 },
    nowMs,
  });

  const plan = buildSurplusSandboxLintPlan({
    evaluation: surplusEval,
    wikiHealth: { aclEpoch: 3, quarantinedCount: 1, health: { expired: { count: 2 }, staleReferences: [{ id: 's1' }] } },
    policy: { autonomy: 'auto-draft' },
  });
  assert.equal(plan.eligible, true);
  assert.equal(plan.mode, 'safe-sandbox-auto-draft');
  assert.equal(plan.writeGuard, 'sandbox-only-no-prod-merge');
  assert.ok(plan.tasks.length >= 3);
  assert.ok(plan.tasks.every(t => t.sandboxOnly === true));
  assert.equal(plan.tasks[0].priority, 'high');
  assert.equal(plan.wikiSummary.expiredCount, 2);

  // Busy foreground host must NOT launch autonomous surplus lint
  const busyPlan = buildSurplusSandboxLintPlan({
    evaluation: { ...surplusEval, physicalLoad: 0.88, shouldPauseBackground: true },
    policy: { autonomy: 'auto-draft' },
  });
  assert.equal(busyPlan.eligible, false);
  assert.equal(busyPlan.mode, 'quiet');
  assert.equal(busyPlan.tasks.length, 0);

  // Paid credit pressure must NEVER burn paid credits as "surplus"
  const paidPlan = buildSurplusSandboxLintPlan({
    evaluation: { ...surplusEval, hasPaidCreditPressure: true },
    policy: { autonomy: 'auto-draft' },
  });
  assert.equal(paidPlan.eligible, false);
  assert.ok(paidPlan.blockedReasons.includes('conservation-required'));
});

test('Pass C visual polish invariants: Cmd+K single-line 4-col grid + Spatial Canvas approval-receipt CSS inside EGD-DESIGN-V9-PASSC', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const m = css.match(/\/\* EGD-DESIGN-V9-PASSC-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-PASSC-END \*\//);
  assert.ok(m, 'EGD-DESIGN-V9-PASSC block exists');
  assert.match(m[1], /grid-template-columns:\s*72px minmax\(0, 1fr\) auto auto;/);
  assert.match(m[1], /\.egd-vbrief-approval-receipt/);
  assert.doesNotMatch(m[1], /!important|backdrop-filter|#[0-9a-fA-F]{3,8}\b/);
});
