import test from 'node:test';
import assert from 'node:assert/strict';

import {
  POV_PACKET_SCHEMA,
  VALID_ACTOR_ROLES,
  REQUIRED_READOUT_FIELDS,
  FORBIDDEN_CONTEXT_KEYS,
  buildPovAuditorPacket,
  computeOverlapPairsFromRects,
  computeBoxVariancePx,
  validateBlindAuditorVerdict,
  formatBlindAuditorPrompt,
} from './pov-harness-packet.mjs';

function makeCleanInput(overrides = {}) {
  return {
    horizon: {
      actorRole: 'first_time_user',
      stepIndex: 2,
      visibleHistorySummary: [
        't0: 보드 열기',
        't1: 자원 팝오버 열기',
        't2: 팝오버와 주변 영역 상태 확인',
      ],
      ...(overrides.horizon ?? {}),
    },
    temporalArtifact: {
      videoPath: 'artifacts/flow17.mp4',
      keyframes: ['t0_before.png', 't1_mid_action.png', 't2_after_settle.png'],
      keycastOverlayEnabled: true,
      ...(overrides.temporalArtifact ?? {}),
    },
    externalizedSketchpad: {
      viewport: { width: 1280, height: 800 },
      visibleSurfaces: [
        {
          id: 'resource-popover',
          label: 'Resource Popover',
          rect: { x: 880, y: 120, w: 320, h: 240 },
          zIndex: 20,
        },
        {
          id: 'canvas-minimap',
          label: 'Canvas Minimap',
          rect: { x: 960, y: 560, w: 260, h: 180 },
          zIndex: 10,
        },
      ],
      overlapPairsPx2: [],
      escapeStepsRequired: 1,
      boxVarianceUnderTickPx: 0,
      ...(overrides.externalizedSketchpad ?? {}),
    },
    ...(overrides.root ?? {}),
  };
}

function makeEvidenceReadout(overrides = {}) {
  return {
    peripheral_object_count_and_duplicates:
      'Observed 1 top toolbar, 1 resource popover, 1 minimap, and 3 canvas cards; zero duplicated buttons or panels.',
    first_3s_visual_hierarchy_and_occlusion:
      'Primary eye focus lands on the opened resource popover with clean separation from the minimap and zero clipped text.',
    t0_to_t2_causal_delta_and_escape_check:
      'From t0 to t2 the popover opens smoothly with 0px ticker jitter, and a single Esc press dismisses it cleanly.',
    single_strongest_human_friction_point:
      'The secondary filter icon inside the popover header has low label clarity for a first-time user.',
    ...overrides,
  };
}

test('exports canonical schema, readout fields, and forbidden context keys as frozen constants', () => {
  assert.equal(POV_PACKET_SCHEMA, 'egdesk.pov-auditor-packet/1');
  assert.deepEqual(VALID_ACTOR_ROLES, [
    'first_time_user',
    'office_operator',
    'domain_reviewer',
  ]);
  assert.deepEqual(REQUIRED_READOUT_FIELDS, [
    'peripheral_object_count_and_duplicates',
    'first_3s_visual_hierarchy_and_occlusion',
    't0_to_t2_causal_delta_and_escape_check',
    'single_strongest_human_friction_point',
  ]);
  assert.deepEqual(FORBIDDEN_CONTEXT_KEYS, [
    'source_code',
    'sourceCode',
    'git_diff',
    'gitDiff',
    'cssPatch',
    'implementer_claim',
    'implementerClaim',
    'future_steps',
    'futureSteps',
    'codePath',
    'authorNotes',
  ]);
  assert.equal(Object.isFrozen(REQUIRED_READOUT_FIELDS), true);
  assert.equal(Object.isFrozen(FORBIDDEN_CONTEXT_KEYS), true);
});

test('Context Firewall recursively strips all forbidden code/diff/claim/future keys and records them', () => {
  const dirtyInput = makeCleanInput({
    root: {
      source_code: 'export function fixOverlap() { return true; }',
      gitDiff: 'diff --git a/ui.js b/ui.js\n@@ -1,2 +1,3 @@',
      cssPatch: '.popover { z-index: 9999; }',
      implementer_claim: 'Fixed verified, all tests pass!',
      future_steps: ['t3: merge PR', 't4: deploy'],
      codePath: 'apps/firefox-ui-demo/scripts/demo.mjs',
      authorNotes: 'Trust me this is completely done',
      nestedScratch: [
        {
          sourceCode: 'const hidden = 42;',
          git_diff: '--- a/x.css\n+++ b/x.css',
          implementerClaim: 'P0/P1 = 0',
        },
      ],
    },
    horizon: {
      futureSteps: ['t9: hidden future plan'],
    },
    externalizedSketchpad: {
      visibleSurfaces: [
        {
          id: 'popover-card',
          label: 'Resource Popover',
          rect: { x: 100, y: 100, w: 200, h: 150 },
          zIndex: 15,
          sourceCode: 'function secretRender() {}',
          authorNotes: 'do not report overlap here',
        },
      ],
    },
  });

  const packet = buildPovAuditorPacket(dirtyInput);
  assert.equal(packet.schema, POV_PACKET_SCHEMA);
  assert.deepEqual(packet.requiredReadoutBeforeVerdict, [...REQUIRED_READOUT_FIELDS]);

  const stripped = new Set(packet.horizon.forbiddenContextStripped);
  for (const key of FORBIDDEN_CONTEXT_KEYS) {
    assert.equal(stripped.has(key), true, `expected ${key} to be recorded as stripped`);
  }

  const serialized = JSON.stringify(packet);
  assert.doesNotMatch(serialized, /fixOverlap/);
  assert.doesNotMatch(serialized, /secretRender/);
  assert.doesNotMatch(serialized, /Trust me this is completely done/);
  assert.doesNotMatch(serialized, /hidden future plan/);
  assert.doesNotMatch(serialized, /nestedScratch/);
  assert.equal('source_code' in packet, false);
  assert.equal('gitDiff' in packet, false);
  assert.equal('cssPatch' in packet, false);
  assert.equal('authorNotes' in packet.externalizedSketchpad.visibleSurfaces[0], false);
});

test('Context Firewall redacts inline code diffs, git hashes, CSS patches, and implementer claims in free text', () => {
  const dirtyTextInput = makeCleanInput({
    root: {
      actorGoal: 'Check popover layout after commit a9f3b21c and 수정 완료',
    },
    horizon: {
      stepIndex: 2,
      visibleHistorySummary: [
        't0: 보드 열기 (apps/firefox-ui-demo/scripts/layout.mjs:44)',
        't1: 팝오버 열기 diff --git a/popover.css b/popover.css @@ -10,2 +10,3 @@ z-index: 9999;',
        't2: 버튼 확인 - already fixed, all tests pass, P0/P1 0건 (commit deadbeef1234)',
      ],
    },
    externalizedSketchpad: {
      visibleSurfaces: [
        {
          id: 'popover',
          label: 'Popover (구현 완료 9a8b7c6d)',
          rect: { x: 10, y: 20, w: 200, h: 120 },
          zIndex: 5,
        },
      ],
    },
  });

  const packet = buildPovAuditorPacket(dirtyTextInput);
  const historyJoined = packet.horizon.visibleHistorySummary.join('\n');

  assert.doesNotMatch(historyJoined, /layout\.mjs/);
  assert.doesNotMatch(historyJoined, /diff --git/);
  assert.doesNotMatch(historyJoined, /@@ -10,2 \+10,3 @@/);
  assert.doesNotMatch(historyJoined, /z-index\s*:\s*9999/);
  assert.doesNotMatch(historyJoined, /already fixed/i);
  assert.doesNotMatch(historyJoined, /all tests pass/i);
  assert.doesNotMatch(historyJoined, /P0\/P1 0건/);
  assert.doesNotMatch(historyJoined, /deadbeef1234/);
  assert.match(historyJoined, /보드 열기/);
  assert.match(historyJoined, /팝오버 열기/);

  assert.doesNotMatch(packet.actorGoal, /a9f3b21c/);
  assert.doesNotMatch(packet.actorGoal, /수정 완료/);
  assert.doesNotMatch(packet.externalizedSketchpad.visibleSurfaces[0].label, /구현 완료/);
  assert.doesNotMatch(packet.externalizedSketchpad.visibleSurfaces[0].label, /9a8b7c6d/);

  const stripped = new Set(packet.horizon.forbiddenContextStripped);
  assert.equal(stripped.has('source_code'), true);
  assert.equal(stripped.has('git_diff'), true);
  assert.equal(stripped.has('cssPatch'), true);
  assert.equal(stripped.has('git_hash'), true);
  assert.equal(stripped.has('implementer_claim'), true);

  // Packet construction is idempotent once sanitized
  const rebuilt = buildPovAuditorPacket(packet);
  assert.deepEqual(rebuilt, packet);
});

test('Horizon <= stepIndex truncation drops future steps for explicit tN prefixes, objects, and plain indices', () => {
  const explicitPrefixPacket = buildPovAuditorPacket(
    makeCleanInput({
      horizon: {
        actorRole: 'office_operator',
        stepIndex: 2,
        visibleHistorySummary: [
          't0: 데스크 열기',
          't1: 검색창 입력',
          't2: 결과 카드 클릭',
          't3: 아직 일어나지 않은 결제 승인',
          'step 4: 미래 보고서 내보내기',
        ],
      },
    }),
  );

  assert.deepEqual(explicitPrefixPacket.horizon.visibleHistorySummary, [
    't0: 데스크 열기',
    't1: 검색창 입력',
    't2: 결과 카드 클릭',
  ]);
  assert.equal(
    explicitPrefixPacket.horizon.forbiddenContextStripped.includes('future_steps'),
    true,
  );

  const plainIndexPacket = buildPovAuditorPacket(
    makeCleanInput({
      horizon: {
        actorRole: 'domain_reviewer',
        stepIndex: 1,
        visibleHistorySummary: [
          'Open workspace board',
          'Open resource panel',
          'Future step at index 2',
          'Future step at index 3',
        ],
      },
    }),
  );

  assert.deepEqual(plainIndexPacket.horizon.visibleHistorySummary, [
    'Open workspace board',
    'Open resource panel',
  ]);
  assert.equal(
    plainIndexPacket.horizon.forbiddenContextStripped.includes('future_steps'),
    true,
  );

  const objectEntriesPacket = buildPovAuditorPacket(
    makeCleanInput({
      horizon: {
        stepIndex: 0,
        visibleHistorySummary: [
          { stepIndex: 0, summary: 'Initial board mounted' },
          { stepIndex: 1, summary: 'User clicks button in future' },
        ],
      },
    }),
  );

  assert.deepEqual(objectEntriesPacket.horizon.visibleHistorySummary, [
    't0: Initial board mounted',
  ]);
  assert.equal(
    objectEntriesPacket.horizon.forbiddenContextStripped.includes('future_steps'),
    true,
  );
});

test('buildPovAuditorPacket validates required fields and auto-computes overlapPairsPx2 when omitted', () => {
  assert.throws(
    () => buildPovAuditorPacket(makeCleanInput({ horizon: { actorRole: 'developer_god_mode' } })),
    /actorRole/,
  );
  assert.throws(
    () => buildPovAuditorPacket(makeCleanInput({ horizon: { stepIndex: -1 } })),
    /stepIndex/,
  );
  assert.throws(
    () => buildPovAuditorPacket(makeCleanInput({ horizon: { stepIndex: 1.5 } })),
    /stepIndex/,
  );
  assert.throws(
    () => buildPovAuditorPacket(makeCleanInput({ temporalArtifact: { videoPath: '' } })),
    /videoPath/,
  );
  assert.throws(
    () => buildPovAuditorPacket(makeCleanInput({ temporalArtifact: { keycastOverlayEnabled: 'yes' } })),
    /keycastOverlayEnabled/,
  );
  assert.throws(
    () =>
      buildPovAuditorPacket(
        makeCleanInput({ externalizedSketchpad: { viewport: { width: 0, height: 800 } } }),
      ),
    /viewport/,
  );
  assert.throws(
    () =>
      buildPovAuditorPacket(
        makeCleanInput({ externalizedSketchpad: { escapeStepsRequired: -1 } }),
      ),
    /escapeStepsRequired/,
  );

  const autoOverlapInput = makeCleanInput({
    externalizedSketchpad: {
      visibleSurfaces: [
        { id: 'minimap', label: 'Minimap', rect: { x: 100, y: 100, w: 100, h: 100 }, zIndex: 5 },
        { id: 'popover', label: 'Popover', rect: { x: 150, y: 150, w: 100, h: 100 }, zIndex: 20 },
      ],
      overlapPairsPx2: undefined,
    },
  });
  const built = buildPovAuditorPacket(autoOverlapInput);
  assert.deepEqual(built.externalizedSketchpad.overlapPairsPx2, [
    { a: 'minimap', b: 'popover', areaPx2: 2500, aOverB: false },
  ]);
});

test('computeOverlapPairsFromRects handles zero overlap, touching edges, partial overlap, zIndex ordering, and determinism', () => {
  // Zero overlap (disjoint and edge-touching)
  const disjoint = computeOverlapPairsFromRects([
    { id: 'left', label: 'Left', rect: { x: 0, y: 0, w: 100, h: 100 }, zIndex: 1 },
    { id: 'touching-right', label: 'Touching', rect: { x: 100, y: 0, w: 100, h: 100 }, zIndex: 2 },
    { id: 'far', label: 'Far', rect: { x: 400, y: 400, w: 50, h: 50 }, zIndex: 3 },
    { id: 'zero-w', label: 'Collapsed', rect: { x: 20, y: 20, w: 0, h: 50 }, zIndex: 10 },
  ]);
  assert.deepEqual(disjoint, []);

  // Partial overlap + zIndex ordering
  const surfaceA = { id: 'card-alpha', label: 'Alpha', rect: { x: 0, y: 0, w: 120, h: 100 }, zIndex: 10 };
  const surfaceB = { id: 'popover-beta', label: 'Beta', rect: { x: 80, y: 50, w: 100, h: 100 }, zIndex: 30 };
  const surfaceC = { id: 'toast-gamma', label: 'Gamma', rect: { x: 100, y: 60, w: 60, h: 40 }, zIndex: 50 };

  const forward = computeOverlapPairsFromRects([surfaceA, surfaceB, surfaceC]);
  const reversed = computeOverlapPairsFromRects([surfaceC, surfaceB, surfaceA]);

  // Deterministic across input orderings
  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward, [
    // B (80..180, 50..150) & C (100..160, 60..100): 60 * 40 = 2400, zIndex 30 < 50 -> aOverB = false
    { a: 'popover-beta', b: 'toast-gamma', areaPx2: 2400, aOverB: false },
    // A (0..120, 0..100) & B (80..180, 50..150): 40 * 50 = 2000, zIndex 10 < 30 -> aOverB = false
    { a: 'card-alpha', b: 'popover-beta', areaPx2: 2000, aOverB: false },
    // A (0..120, 0..100) & C (100..160, 60..100): 20 * 40 = 800, zIndex 10 < 50 -> aOverB = false
    { a: 'card-alpha', b: 'toast-gamma', areaPx2: 800, aOverB: false },
  ]);

  // Flip zIndex so card-alpha is above popover-beta -> aOverB becomes true
  const flippedZ = computeOverlapPairsFromRects([
    { ...surfaceA, zIndex: 99 },
    { ...surfaceB, zIndex: 10 },
  ]);
  assert.deepEqual(flippedZ, [
    { a: 'card-alpha', b: 'popover-beta', areaPx2: 2000, aOverB: true },
  ]);

  // Equal zIndex tie-break uses later paint order on top
  const tiedZ = computeOverlapPairsFromRects([
    { id: 'a-first', label: 'First', rect: { x: 0, y: 0, w: 50, h: 50 }, zIndex: 5 },
    { id: 'b-second', label: 'Second', rect: { x: 25, y: 25, w: 50, h: 50 }, zIndex: 5 },
  ]);
  assert.deepEqual(tiedZ, [
    { a: 'a-first', b: 'b-second', areaPx2: 625, aOverB: false },
  ]);
});

test('computeBoxVariancePx distinguishes 0px stable frames from 4px live-ticker flicker', () => {
  assert.deepEqual(computeBoxVariancePx([]), {
    dx: 0,
    dy: 0,
    dw: 0,
    dh: 0,
    maxPx: 0,
    flickerDetected: false,
    sampleCount: 0,
  });

  const stable = computeBoxVariancePx([
    { tMs: 0, x: 1020, y: 12, w: 88, h: 24 },
    { tMs: 100, x: 1020, y: 12, w: 88, h: 24 },
    { tMs: 200, x: 1020, y: 12, w: 88, h: 24 },
    { tMs: 300, x: 1020, y: 12, w: 88, h: 24 },
  ]);
  assert.deepEqual(stable, {
    dx: 0,
    dy: 0,
    dw: 0,
    dh: 0,
    maxPx: 0,
    flickerDetected: false,
    sampleCount: 4,
  });

  const flicker4px = computeBoxVariancePx([
    { tMs: 200, x: 1020, y: 12, w: 88, h: 24 },
    { tMs: 0, x: 1020, y: 12, w: 88, h: 24 },
    { tMs: 100, x: 1016, y: 12, w: 92, h: 24 },
    { tMs: 300, x: 1020, y: 13, w: 88, h: 24 },
  ]);
  assert.deepEqual(flicker4px, {
    dx: 4,
    dy: 1,
    dw: 4,
    dh: 0,
    maxPx: 4,
    flickerDetected: true,
    sampleCount: 4,
  });

  assert.throws(
    () => computeBoxVariancePx([{ tMs: 0, x: Number.NaN, y: 0, w: 10, h: 10 }]),
    /finite number/,
  );
});

test('validateBlindAuditorVerdict rejects 1-line rubber-stamp PASS and missing/placeholder readouts', () => {
  const oneLinePass = validateBlindAuditorVerdict('PASS');
  assert.equal(oneLinePass.valid, false);
  assert.equal(oneLinePass.reason, 'NON_EVIDENCE_MISSING_READOUT');
  assert.deepEqual(oneLinePass.missingFields, [...REQUIRED_READOUT_FIELDS]);

  const prosePass = validateBlindAuditorVerdict('PASS - everything looks great to me');
  assert.equal(prosePass.valid, false);
  assert.equal(prosePass.reason, 'NON_EVIDENCE_MISSING_READOUT');

  const missingTwoFields = validateBlindAuditorVerdict({
    verdict: 'PASS',
    readout: {
      peripheral_object_count_and_duplicates: 'Counted 3 panels and 0 duplicate controls.',
      first_3s_visual_hierarchy_and_occlusion: 'Clear visual focus on center sheet with no clipping.',
    },
  });
  assert.equal(missingTwoFields.valid, false);
  assert.equal(missingTwoFields.reason, 'NON_EVIDENCE_MISSING_READOUT');
  assert.deepEqual(missingTwoFields.missingFields, [
    't0_to_t2_causal_delta_and_escape_check',
    'single_strongest_human_friction_point',
  ]);

  const placeholderField = validateBlindAuditorVerdict({
    verdict: 'PASS',
    readout: makeEvidenceReadout({
      single_strongest_human_friction_point: 'ok',
    }),
  });
  assert.equal(placeholderField.valid, false);
  assert.equal(placeholderField.reason, 'NON_EVIDENCE_MISSING_READOUT');
  assert.deepEqual(placeholderField.missingFields, ['single_strongest_human_friction_point']);
});

test('validateBlindAuditorVerdict enforces sketchpad contradiction and blocking-defect gates', () => {
  const cleanPacket = buildPovAuditorPacket(makeCleanInput());

  const contradictionResult = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      contradictsSketchpad: true,
      readout: makeEvidenceReadout(),
    },
    cleanPacket,
  );
  assert.equal(contradictionResult.valid, false);
  assert.equal(contradictionResult.reason, 'SKETCHPAD_CONTRADICTION');

  // Blocking escapeStepsRequired > 1
  const multiEscapePacket = buildPovAuditorPacket(
    makeCleanInput({
      externalizedSketchpad: {
        escapeStepsRequired: 3,
      },
    }),
  );
  const unexplainedEscapePass = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      readout: makeEvidenceReadout(),
    },
    multiEscapePacket,
  );
  assert.equal(unexplainedEscapePass.valid, false);
  assert.equal(unexplainedEscapePass.reason, 'BLOCKING_DEFECT_UNEXPLAINED_PASS');
  assert.equal(unexplainedEscapePass.blockingDefects.length, 1);
  assert.equal(unexplainedEscapePass.blockingDefects[0].type, 'escape_steps_exceeded');

  // Blocking high-priority occlusion pair marked blocking: true
  const blockingOcclusionPacket = buildPovAuditorPacket(
    makeCleanInput({
      externalizedSketchpad: {
        overlapPairsPx2: [
          {
            a: 'canvas-minimap',
            b: 'resource-popover',
            areaPx2: 4200,
            aOverB: false,
            blocking: true,
          },
        ],
      },
    }),
  );
  const unexplainedOcclusionPass = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      readout: makeEvidenceReadout(),
    },
    blockingOcclusionPacket,
  );
  assert.equal(unexplainedOcclusionPass.valid, false);
  assert.equal(unexplainedOcclusionPass.reason, 'BLOCKING_DEFECT_UNEXPLAINED_PASS');
  assert.equal(unexplainedOcclusionPass.blockingDefects[0].type, 'blocking_occlusion');

  // Vague explanation still rejected
  const vagueExplanationPass = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      blockingDefectExplanation: 'Looks acceptable enough for now.',
      readout: makeEvidenceReadout(),
    },
    blockingOcclusionPacket,
  );
  assert.equal(vagueExplanationPass.valid, false);
  assert.equal(vagueExplanationPass.reason, 'BLOCKING_DEFECT_UNEXPLAINED_PASS');

  // Explicit defect-grounded explanation allowed for conditional PASS
  const explainedPass = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      blockingDefectExplanation:
        'The resource-popover intentionally overlays the passive canvas-minimap corner while open and clears immediately on single Esc.',
      readout: makeEvidenceReadout(),
    },
    blockingOcclusionPacket,
  );
  assert.equal(explainedPass.valid, true);
  assert.equal(explainedPass.decision, 'PASS');
});

test('validateBlindAuditorVerdict accepts thorough evidence-backed PASS and FAIL verdicts', () => {
  const cleanPacket = buildPovAuditorPacket(makeCleanInput());

  const validPass = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      contradictsSketchpad: false,
      readout: makeEvidenceReadout(),
    },
    cleanPacket,
  );
  assert.equal(validPass.valid, true);
  assert.equal(validPass.decision, 'PASS');
  assert.equal(validPass.reason, 'VALID_EVIDENCE_BACKED_VERDICT');
  assert.deepEqual(validPass.missingFields, []);
  assert.deepEqual(validPass.errors, []);

  // Thorough FAIL verdict against a packet with blocking overlap + escape defect is accepted
  const defectivePacket = buildPovAuditorPacket(
    makeCleanInput({
      externalizedSketchpad: {
        escapeStepsRequired: 2,
        overlapPairsPx2: [
          {
            a: 'canvas-minimap',
            b: 'resource-popover',
            areaPx2: 6400,
            aOverB: false,
            blocking: true,
          },
        ],
      },
    }),
  );
  const validFail = validateBlindAuditorVerdict({
    decision: 'FAIL',
    packet: defectivePacket,
    observations: makeEvidenceReadout({
      first_3s_visual_hierarchy_and_occlusion:
        'The opened resource popover covers 6400px2 of the minimap controls at the bottom-right corner.',
      t0_to_t2_causal_delta_and_escape_check:
        'Pressing Esc once left the secondary panel stuck open; 2 Esc presses were needed to return to the board.',
      single_strongest_human_friction_point:
        'A tired user cannot tell why Esc did not close the overlapping panel on the first press.',
    }),
  });
  assert.equal(validFail.valid, true);
  assert.equal(validFail.decision, 'FAIL');
  assert.equal(validFail.reason, 'VALID_EVIDENCE_BACKED_VERDICT');
  assert.equal(validFail.blockingDefects.length, 2);
});

test('formatBlindAuditorPrompt builds a bilingual zero-code prompt with zero leaked code or diff terms', () => {
  const dirtyRawInput = makeCleanInput({
    root: {
      actorGoal: 'Open the resource popover and dismiss it cleanly with Esc (commit ab12cd34 수정 완료)',
      source_code: 'export const secret = 1;',
      git_diff: 'diff --git a/a.js b/a.js\n@@ -1 +1 @@',
      cssPatch: 'z-index: 99999;',
      implementer_claim: 'already fixed and all tests pass',
      authorNotes: 'internal engineering note',
    },
    horizon: {
      stepIndex: 1,
      visibleHistorySummary: [
        't0: 작업 보드 열기 (apps/firefox-ui-demo/scripts/panel.mjs:10)',
        't1: 자원 팝오버 열기 (commit 7f8e9a0b 구현 완료)',
        't2: 미래 단계 유출 텍스트',
      ],
    },
    externalizedSketchpad: {
      overlapPairsPx2: [
        {
          a: 'canvas-minimap',
          b: 'resource-popover',
          areaPx2: 3200,
          aOverB: false,
          blocking: true,
        },
      ],
      escapeStepsRequired: 2,
      boxVarianceUnderTickPx: 4,
    },
  });

  const prompt = formatBlindAuditorPrompt(dirtyRawInput);

  // Includes essential POV, temporal, sketchpad, and readout contract info
  assert.match(prompt, /EG-Desk Blind Visual Auditor Review/);
  assert.match(prompt, /step 1/);
  assert.match(prompt, /artifacts\/flow17\.mp4/);
  assert.match(prompt, /t0_before\.png/);
  assert.match(prompt, /1280 x 800/);
  assert.match(prompt, /Escape Steps Required\): 2/);
  assert.match(prompt, /Box Variance Under Tick\): 4 px/);
  assert.match(prompt, /resource-popover covers canvas-minimap: 3200 px2 \[BLOCKING\]/);
  for (const field of REQUIRED_READOUT_FIELDS) {
    assert.ok(prompt.includes(field), `prompt should include required readout field ${field}`);
  }

  // Strictly zero leaked forbidden keys, code/diff terms, git hashes, claims, or future steps
  for (const forbiddenKey of FORBIDDEN_CONTEXT_KEYS) {
    assert.equal(
      prompt.includes(forbiddenKey),
      false,
      `prompt must not expose forbidden key name: ${forbiddenKey}`,
    );
  }
  assert.doesNotMatch(prompt, /diff --git/i);
  assert.doesNotMatch(prompt, /z-index/i);
  assert.doesNotMatch(prompt, /panel\.mjs/i);
  assert.doesNotMatch(prompt, /ab12cd34/i);
  assert.doesNotMatch(prompt, /7f8e9a0b/i);
  assert.doesNotMatch(prompt, /수정 완료/);
  assert.doesNotMatch(prompt, /구현 완료/);
  assert.doesNotMatch(prompt, /already fixed/i);
  assert.doesNotMatch(prompt, /internal engineering note/i);
  assert.doesNotMatch(prompt, /미래 단계 유출 텍스트/);
  assert.doesNotMatch(prompt, /\u2014/);
});

test('Context Firewall preserves natural prose positions while redacting CSS rules and enforces full blocking-defect coverage', () => {
  const packet = buildPovAuditorPacket(
    makeCleanInput({
      horizon: {
        stepIndex: 1,
        visibleHistorySummary: [
          't0: Checked badge position: top-right on clean desk',
          't1: Applied position: fixed; display: flex; to overlay',
        ],
      },
      externalizedSketchpad: {
        escapeStepsRequired: 2,
        overlapPairsPx2: [
          {
            a: 'canvas-minimap',
            b: 'resource-popover',
            areaPx2: 1800,
            aOverB: false,
            blocking: true,
          },
        ],
      },
    }),
  );

  assert.match(packet.horizon.visibleHistorySummary[0], /position: top-right/);
  assert.doesNotMatch(packet.horizon.visibleHistorySummary[1], /position:\s*fixed/i);
  assert.doesNotMatch(packet.horizon.visibleHistorySummary[1], /display:\s*flex/i);
  assert.equal(packet.horizon.forbiddenContextStripped.includes('cssPatch'), true);

  // Addressing only escape while ignoring blocking overlap must still reject PASS
  const partialExplanation = validateBlindAuditorVerdict(
    {
      verdict: 'PASS',
      blockingDefectExplanation: 'Esc step 1 closes inner filter before step 2 closes modal.',
      readout: makeEvidenceReadout(),
    },
    packet,
  );
  assert.equal(partialExplanation.valid, false);
  assert.equal(partialExplanation.reason, 'BLOCKING_DEFECT_UNEXPLAINED_PASS');

  // JSON-serialized valid verdict string is parsed and accepted on a clean packet
  const cleanPacket = buildPovAuditorPacket(makeCleanInput());
  const jsonVerdict = validateBlindAuditorVerdict(
    JSON.stringify({
      verdict: 'PASS',
      contradictsSketchpad: false,
      readout: makeEvidenceReadout(),
    }),
    cleanPacket,
  );
  assert.equal(jsonVerdict.valid, true);
  assert.equal(jsonVerdict.decision, 'PASS');
});
