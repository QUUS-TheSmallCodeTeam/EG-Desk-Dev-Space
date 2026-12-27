import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

function makeApprovalReceiptBrief(overrides = {}) {
  return {
    schemaVersion: 2,
    title: '승인 요청 확인',
    blocks: [
      {
        type: 'approval-receipt',
        actionType: 'send-email',
        headline: '고객 안내 메일을 발송합니다',
        targetLabel: '영업팀 메일함',
        previewLines: ['안녕하세요, 요청하신 일정 안내드립니다.'],
        consequence: '외부 수신자에게 메일이 즉시 발송됩니다.',
        approveLabel: '승인하고 실행',
        cancelLabel: '취소',
        ...overrides,
      },
    ],
  };
}

test('hunt-schema r7 ReDoS: long space/tab/mixed runs without line breaks stay linear time in detectApprovalReceiptJargon and validateVisualBrief', () => {
  const cases = [
    ['50k spaces + x', ' '.repeat(50000) + 'x', true],
    ['50k tabs + x', '\t'.repeat(50000) + 'x', true],
    ['100k spaces between chars', 'a' + ' '.repeat(100000) + 'x', true],
    ['Bearer + 50k spaces + !', 'Bearer ' + ' '.repeat(50000) + '!', true],
    ['combining Bearer + 50k tabs + !', 'a\u0301Bearer' + '\t'.repeat(50000) + '!', true],
    ['combining x + 50k mixed sp/tab + !', 'a\u0301x' + ' \t'.repeat(25000) + '!', true],
    ['hyphen + 50k spaces + x', '-' + ' '.repeat(50000) + 'x', true],
    ['b + 50k NUL + x (detect only)', 'b' + '\u0000'.repeat(50000) + 'x', false],
  ];

  for (const [label, payload, expectValidBrief] of cases) {
    const t0 = performance.now();
    assert.equal(detectApprovalReceiptJargon(payload), null, `${label} should not false-positive`);
    const detMs = performance.now() - t0;
    assert.ok(detMs < 100, `${label} detectApprovalReceiptJargon took ${detMs.toFixed(1)}ms (expected <100ms, ReDoS)`);

    const t1 = performance.now();
    const res = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [payload] }));
    const valMs = performance.now() - t1;
    assert.equal(res.ok, expectValidBrief, `${label} validateVisualBrief ok mismatch`);
    assert.ok(valMs < 100, `${label} validateVisualBrief took ${valMs.toFixed(1)}ms (expected <100ms, ReDoS)`);
  }
});

test('hunt-schema r7 equivalence: linear line-separator whitespace trimming preserves secret detection and benign handling', () => {
  for (const payload of [
    'Bea \n rer \n supersecrettoken12345',
    'sk- \n\tproj-1234567890abcdef',
    'a\u{E0100}Bea \n rer \n supersecrettoken12345',
    '비밀 \t\n 번호: topsecret99',
  ]) {
    assert.notEqual(detectApprovalReceiptJargon(payload), null, `must catch ${JSON.stringify(payload)}`);
    const res = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [payload] }));
    assert.equal(res.ok, false, `must reject ${JSON.stringify(payload)}`);
  }

  for (const benign of [
    '오후 3시 점검 안내\n  담당: 운영팀',
    '10만토큰: 완료\n  정상 안내',
    'desk\n-1234567890abcdef',
  ]) {
    assert.equal(detectApprovalReceiptJargon(benign), null, `must allow ${JSON.stringify(benign)}`);
    const res = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [benign] }));
    assert.equal(res.ok, true, `must accept ${JSON.stringify(benign)}`);
  }
});
