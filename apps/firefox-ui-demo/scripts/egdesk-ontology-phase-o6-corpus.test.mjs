import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  candidatesFromOntologyGraph,
  findRecallCandidatesForQuery,
} from '../helper/egdesk-context-setup.mjs';
import { detectTurnMemoryIntent } from '../helper/ontology-recall-query.mjs';
import {
  analyzeCorrectionsCorpusDirectory,
  isInsideRepoPath,
} from './audit-ontology-corrections-corpus.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_SCRIPT = path.join(THIS_DIR, 'audit-ontology-corrections-corpus.mjs');

function makeNode(id, label, extra = {}) {
  return {
    id,
    type: 'world_subject',
    layer: 'virtual',
    path: `ontology/${id}.md`,
    body: `# ${label}`,
    label,
    ...extra,
  };
}

function makeFact(id, subjectId, value, extra = {}) {
  return {
    id,
    type: 'fact',
    layer: 'virtual',
    path: `ontology/facts/${id}.md`,
    body: value,
    label: value,
    about: subjectId,
    subjectId,
    value,
    timeSlice: 'present',
    ...extra,
  };
}

// ---- Group 1: Pure Deterministic detectTurnMemoryIntent ----

test('O6-01: detectTurnMemoryIntent accurately detects Korean correction and negation turns deterministically', () => {
  const correctionSamples = [
    '아니 5432 말고 5433으로 바꿔',
    '그게 아니라 배포 포트 8443 대신 9443으로 고쳐줘',
    '틀렸어, 기본 포트는 5433으로 수정해',
    '아니야 회사서버 말고 결제시스템으로 변경하자',
  ];
  for (const sample of correctionSamples) {
    const intent = detectTurnMemoryIntent(sample);
    assert.equal(intent.isCorrection, true, `"${sample}" should detect isCorrection=true`);
    assert.equal(intent.isCancellation, false, `"${sample}" should not trigger isCancellation`);
    assert.equal(intent.isDeferral, false, `"${sample}" should not trigger isDeferral`);
    assert.equal(intent.preferredSlices[0], 'present', `"${sample}" should prefer present slice first`);
    assert.ok(intent.preferredSlices.includes('future'), `"${sample}" should include future slice`);
    // Determinism check
    assert.deepEqual(detectTurnMemoryIntent(sample), intent);
  }
});

test('O6-02: detectTurnMemoryIntent separates active cancellation/deferral commands from past/history recall checks', () => {
  for (const q of ['그거 취소', '금요일 배포 취소해줘', '자동 실행 하지 마', '배경 작업 중단해']) {
    const intent = detectTurnMemoryIntent(q);
    assert.equal(intent.isCancellation, true, `"${q}" should detect isCancellation=true`);
    assert.equal(intent.preferredSlices[0], 'present');
    assert.ok(intent.preferredSlices.includes('future'));
  }

  for (const q of ['배포 일정 보류하자', '이건 나중에 할게', '일단 넘어가줘']) {
    const intent = detectTurnMemoryIntent(q);
    assert.equal(intent.isDeferral, true, `"${q}" should detect isDeferral=true`);
    assert.equal(intent.preferredSlices[0], 'present');
    assert.ok(intent.preferredSlices.includes('future'));
  }

  for (const q of ['전에 뭐였지?', '취소된 일정 알려줘', '지난번 포트 기억나?', '원래 설정이 뭐였어?', '보류된 안건 확인']) {
    const intent = detectTurnMemoryIntent(q);
    assert.equal(intent.isCancellation, false, `"${q}" is a past check, not an active cancellation command`);
    assert.equal(intent.isDeferral, false, `"${q}" is a past check, not an active deferral command`);
    assert.equal(intent.isRecallCheck, true, `"${q}" should detect isRecallCheck=true`);
    assert.equal(intent.preferredSlices[0], 'past', `"${q}" should prioritize past slice`);
  }

  const neutral = detectTurnMemoryIntent('회사서버 포트 알려줘');
  assert.deepEqual(neutral, {
    isCorrection: false,
    isCancellation: false,
    isDeferral: false,
    isRecallCheck: false,
    preferredSlices: ['present'],
  });

  const future = detectTurnMemoryIntent('내일 배포 예정 일정 확인');
  assert.equal(future.preferredSlices[0], 'future');

  const empty = detectTurnMemoryIntent('');
  assert.deepEqual(empty, {
    isCorrection: false,
    isCancellation: false,
    isDeferral: false,
    isRecallCheck: false,
    preferredSlices: ['present'],
  });
});

// ---- Group 2: Correction & Negation Recall Precision ----

test('O6-03: correction query boosts active present/planned record and prevents negation filler dilution', () => {
  const g = {
    nodes: [
      makeNode('pg-cluster', 'PostgreSQL', { aliases: ['포스트그레스'] }),
      makeFact('f-pg-port-present', 'pg-cluster', '기본 포트는 5432번이다', {
        timeSlice: 'present',
        status: 'active',
      }),
      makeFact('f-pg-port-past', 'pg-cluster', '예전 포트는 5432번으로 임시 테스트했다', {
        timeSlice: 'past',
        status: 'superseded',
      }),
      makeFact('f-pg-ver', 'pg-cluster', '현재 버전은 16.4이다', {
        timeSlice: 'present',
        status: 'active',
      }),
      makeNode('noise-notes', '잡담 메모'),
      makeFact('f-noise-fillers', 'noise-notes', '아니 그게 아니라 이거 말고 대신 바꿔 고쳐 틀렸다고 했다', {
        timeSlice: 'present',
        status: 'active',
      }),
    ],
    edges: [
      { id: 'e1', source: 'f-pg-port-present', target: 'pg-cluster', relation: 'about' },
      { id: 'e2', source: 'f-pg-port-past', target: 'pg-cluster', relation: 'about' },
      { id: 'e3', source: 'f-pg-ver', target: 'pg-cluster', relation: 'about' },
      { id: 'e4', source: 'f-noise-fillers', target: 'noise-notes', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // 1. Direct numeric correction without subject name
  const hits1 = findRecallCandidatesForQuery(cands, '아니 5432 말고 5433으로 바꿔');
  const ids1 = hits1.map((c) => c.id);
  assert.equal(ids1[0], 'ontology:f-pg-port-present', 'active present 5432 fact must rank #1');
  const pastIdx1 = ids1.indexOf('ontology:f-pg-port-past');
  assert.ok(pastIdx1 === -1 || pastIdx1 > 0, 'past superseded fact must rank below active present fact');
  assert.equal(ids1.includes('ontology:f-noise-fillers'), false, 'filler negation words must not match noise fact');

  // 2. Subject + negation correction
  const hits2 = findRecallCandidatesForQuery(cands, '그게 아니라 PostgreSQL 포트 5432 대신 5433으로 고쳐줘');
  const ids2 = hits2.map((c) => c.id);
  assert.ok(ids2.includes('ontology:pg-cluster'));
  const presentIdx2 = ids2.indexOf('ontology:f-pg-port-present');
  const pastIdx2 = ids2.indexOf('ontology:f-pg-port-past');
  const verIdx2 = ids2.indexOf('ontology:f-pg-ver');
  assert.ok(presentIdx2 >= 0, 'present port fact must be recalled');
  assert.ok(pastIdx2 === -1 || presentIdx2 < pastIdx2, 'active present fact must outrank past fact');
  assert.ok(verIdx2 === -1 || presentIdx2 < verIdx2, 'port fact must outrank unrelated version sibling');
  assert.equal(ids2.includes('ontology:f-noise-fillers'), false, 'unrelated filler noise must be excluded');
});

// ---- Group 3: Active Cancellation / Deferral vs Past History Checks ----

test('O6-04: active cancellation/deferral queries with anaphora boost active planned/present items over already-cancelled past records', () => {
  const g = {
    nodes: [
      makeNode('deploy-sched', '배포 일정', { aliases: ['배포일정'] }),
      makeFact('f-deploy-planned', 'deploy-sched', '이번 주 금요일 오후 3시 배포 예정', {
        timeSlice: 'future',
        status: 'planned',
      }),
      makeFact('f-deploy-cancelled', 'deploy-sched', '지난달 배포 일정은 취소 처리되었다', {
        timeSlice: 'past',
        status: 'cancelled',
      }),
      makeNode('weekly-sync', '주간 회의'),
      makeFact('f-sync-active', 'weekly-sync', '매주 월요일 오전 10시 회의 진행', {
        timeSlice: 'present',
        status: 'active',
      }),
    ],
    edges: [
      { id: 'e1', source: 'f-deploy-planned', target: 'deploy-sched', relation: 'about' },
      { id: 'e2', source: 'f-deploy-cancelled', target: 'deploy-sched', relation: 'about' },
      { id: 'e3', source: 'f-sync-active', target: 'weekly-sync', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // "그거 취소" with recent context must target active planned deployment, NOT the old already-cancelled record!
  const hitsCancel = findRecallCandidatesForQuery(cands, '그거 취소', {
    recentQueries: ['배포 일정 언제야?'],
  });
  const cancelIds = hitsCancel.map((c) => c.id);
  const plannedIdx = cancelIds.indexOf('ontology:f-deploy-planned');
  const oldCancelledIdx = cancelIds.indexOf('ontology:f-deploy-cancelled');
  assert.ok(cancelIds.includes('ontology:deploy-sched'));
  assert.ok(plannedIdx >= 0, 'active planned deployment must be recalled');
  assert.ok(oldCancelledIdx === -1 || plannedIdx < oldCancelledIdx, 'active planned item must outrank already-cancelled past item');
  assert.equal(cancelIds.includes('ontology:f-sync-active'), false, 'unrelated meeting must not bleed');

  // "그건 나중에 보류해" (colloquial contraction anaphora "그건")
  const hitsDefer = findRecallCandidatesForQuery(cands, '그건 나중에 보류해', {
    recentQueries: ['배포 일정 확인해줘'],
  });
  const deferIds = hitsDefer.map((c) => c.id);
  const deferPlannedIdx = deferIds.indexOf('ontology:f-deploy-planned');
  const deferCancelledIdx = deferIds.indexOf('ontology:f-deploy-cancelled');
  assert.ok(deferPlannedIdx >= 0);
  assert.ok(deferCancelledIdx === -1 || deferPlannedIdx < deferCancelledIdx);
});

test('O6-05: past/history check queries ("전에 뭐였지", "취소된 일정") keep past and cancelled records cleanly findable at top', () => {
  const g = {
    nodes: [
      makeNode('deploy-sched', '배포 일정', { aliases: ['배포일정'] }),
      makeFact('f-deploy-planned', 'deploy-sched', '다음 주 화요일 배포 예정', {
        timeSlice: 'future',
        status: 'planned',
      }),
      makeFact('f-deploy-cancelled', 'deploy-sched', '이번 주 금요일 릴리즈 일정', {
        timeSlice: 'past',
        status: 'cancelled',
      }),
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-srv-port-now', 'company-server', '현재 SSH 포트는 2222번이다', {
        timeSlice: 'present',
        status: 'active',
      }),
      makeFact('f-srv-port-past', 'company-server', '기존 SSH 포트는 22번이었다', {
        timeSlice: 'past',
        status: 'superseded',
      }),
    ],
    edges: [
      { id: 'e1', source: 'f-deploy-planned', target: 'deploy-sched', relation: 'about' },
      { id: 'e2', source: 'f-deploy-cancelled', target: 'deploy-sched', relation: 'about' },
      { id: 'e3', source: 'f-srv-port-now', target: 'company-server', relation: 'about' },
      { id: 'e4', source: 'f-srv-port-past', target: 'company-server', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  // 1. "취소된 일정" surfaces cancelled record even when "취소" is only in candidate.status!
  const cancelCheckHits = findRecallCandidatesForQuery(cands, '취소된 일정');
  const cancelCheckIds = cancelCheckHits.map((c) => c.id);
  const cancelledIdx = cancelCheckIds.indexOf('ontology:f-deploy-cancelled');
  const plannedIdx = cancelCheckIds.indexOf('ontology:f-deploy-planned');
  assert.ok(cancelledIdx >= 0, 'cancelled schedule record must be found');
  assert.ok(plannedIdx === -1 || cancelledIdx < plannedIdx, 'cancelled record must outrank active planned schedule');

  // 2. "전에 뭐였지?" with recentQueries resolves prior subject and prioritizes past record!
  const pastCheckHits = findRecallCandidatesForQuery(cands, '전에 뭐였지?', {
    recentQueries: ['회사서버 포트 알려줘'],
  });
  const pastCheckIds = pastCheckHits.map((c) => c.id);
  const pastPortIdx = pastCheckIds.indexOf('ontology:f-srv-port-past');
  const nowPortIdx = pastCheckIds.indexOf('ontology:f-srv-port-now');
  assert.ok(pastPortIdx >= 0, 'past SSH port record must be recalled');
  assert.ok(nowPortIdx === -1 || pastPortIdx < nowPortIdx, 'past port record must outrank present port on "전에 뭐였지?"');
});

// ---- Group 4: Colloquial Contractions & Multi-Clause Synthetic Turns ----

test('O6-06: colloquial Korean contraction turns preserve accurate subject/fact recall without noise', () => {
  const g = {
    nodes: [
      makeNode('company-server', '회사 서버', { aliases: ['회사서버'] }),
      makeFact('f-srv-port', 'company-server', 'SSH 포트는 2222번이다'),
      makeNode('pay-sys', '결제 시스템', { aliases: ['결제시스템'] }),
      makeFact('f-pay-queue', 'pay-sys', '결제 대기열 타임아웃은 30초다'),
    ],
    edges: [
      { id: 'e1', source: 'f-srv-port', target: 'company-server', relation: 'about' },
      { id: 'e2', source: 'f-pay-queue', target: 'pay-sys', relation: 'about' },
    ],
  };
  const cands = candidatesFromOntologyGraph(g);

  const hits1 = findRecallCandidatesForQuery(cands, '회사서버 설정이 안보이는데 포트 뭐였지?');
  assert.ok(hits1.some((c) => c.id === 'ontology:company-server'));
  assert.ok(hits1.some((c) => c.id === 'ontology:f-srv-port'));
  assert.equal(hits1.some((c) => c.id === 'ontology:f-pay-queue'), false);

  const hits2 = findRecallCandidatesForQuery(cands, '결제시스템 왜 멈췄어? 타임아웃 확인해줘');
  assert.ok(hits2.some((c) => c.id === 'ontology:pay-sys'));
  assert.ok(hits2.some((c) => c.id === 'ontology:f-pay-queue'));
  assert.equal(hits2.some((c) => c.id === 'ontology:f-srv-port'), false);
});

// ---- Group 5: External-Only Corrections Corpus Audit Script ----

test('O6-07: audit-ontology-corrections-corpus.mjs refuses in-repo paths and emits aggregate-only counts on external synthetic JSONL', async (t) => {
  assert.equal(isInsideRepoPath(THIS_DIR), true);
  await assert.rejects(
    () => analyzeCorrectionsCorpusDirectory(THIS_DIR),
    (err) => err && err.code === 'IN_REPO_INPUT_FORBIDDEN',
  );

  const badCli = spawnSync(process.execPath, [AUDIT_SCRIPT, '--input', THIS_DIR], { encoding: 'utf8' });
  assert.notEqual(badCli.status, 0, 'CLI must exit non-zero for in-repo path');
  assert.match(badCli.stderr, /Refusing in-repo/i);

  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-o6-corpus-'));
  t.after(() => fs.rmSync(extDir, { recursive: true, force: true }));
  const examplesDir = path.join(extDir, 'examples');
  fs.mkdirSync(examplesDir, { recursive: true });

  const sentinel = 'SYNTHETIC_PRIVACY_SENTINEL_NEVER_ECHO_4242';
  const syntheticRows = [
    { user: { text: `아니 5432 말고 5433으로 바꿔줘 ${sentinel}` } },
    { user: { text: '그게 아니라 대신 8443으로 고쳐, 틀렸어' } },
    { user: { text: '그거 취소하고 배경 작업은 중단해' } },
    { user: { text: '이건 보류하고 일단 넘어가자, 나중에 할게' } },
    { user: { text: '전에 지난번에 아까 방금 기억한 포트 뭐였지?' } },
    { user: { text: '메뉴가 안보이는데 안걸린거야? 붙여넣는거만 왜 멈췄어' } },
  ];
  fs.writeFileSync(
    path.join(examplesDir, 'synthetic-corrections.jsonl'),
    `${syntheticRows.map((r) => JSON.stringify(r)).join('\n')}\n`,
    'utf8',
  );

  const cliRun = spawnSync(process.execPath, [AUDIT_SCRIPT, '--input', extDir], { encoding: 'utf8' });
  assert.equal(cliRun.status, 0, `CLI stderr: ${cliRun.stderr}`);

  assert.equal(cliRun.stdout.includes(sentinel), false, 'stdout must never leak verbatim user text');
  assert.equal(cliRun.stdout.includes('synthetic-corrections.jsonl'), false, 'stdout must never leak filenames');

  const stats = JSON.parse(cliRun.stdout);
  assert.equal(stats.filesAnalyzed, 1);
  assert.equal(stats.totalTurns, 6);
  assert.equal(stats.hangulTurns, 6);
  assert.ok(stats.corrections.turnsWithAnyCue >= 2);
  assert.ok(stats.corrections.byCue['아니'] >= 1);
  assert.ok(stats.corrections.byCue['말고'] >= 1);
  assert.ok(stats.corrections.byCue['대신'] >= 1);
  assert.ok(stats.corrections.byCue['바꿔'] >= 1);
  assert.ok(stats.corrections.byCue['고쳐'] >= 1);
  assert.ok(stats.corrections.byCue['틀렸'] >= 1);
  assert.ok(stats.corrections.byCue['그게 아니라'] >= 1);
  assert.ok(stats.cancellationDeferral.turnsWithAnyCue >= 2);
  assert.ok(stats.cancellationDeferral.byCue['취소'] >= 1);
  assert.ok(stats.cancellationDeferral.byCue['중단'] >= 1);
  assert.ok(stats.cancellationDeferral.byCue['보류'] >= 1);
  assert.ok(stats.cancellationDeferral.byCue['나중에'] >= 1);
  assert.ok(stats.cancellationDeferral.byCue['일단 넘어가'] >= 1);
  assert.ok(stats.memoryRecallCheck.turnsWithAnyCue >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['기억'] >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['아까'] >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['방금'] >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['전에'] >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['지난번'] >= 1);
  assert.ok(stats.memoryRecallCheck.byCue['뭐였지'] >= 1);
  assert.ok(stats.colloquialContractions.turnsWithAnyPattern >= 1);
  assert.ok(stats.colloquialContractions.byPattern.neg_an_no_space >= 1);
  assert.ok(stats.colloquialContractions.byPattern.geo_contraction_no_space >= 1);
  assert.ok(stats.colloquialContractions.byPattern.why_symptom_interrogative >= 1);
});
