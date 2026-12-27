import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

test('approval-receipt blocks Unicode Cf/bidi/VS/LS/PS, double-split Bearer, and mixed-whitespace secret smuggling', () => {
  const smuggledCases = [
    ['LRM sk-', 'sk-\u200eproj-1234567890abcdef'],
    ['RLM sk-', 'sk-\u200fproj-1234567890abcdef'],
    ['LRE sk-', 'sk-\u202aproj-1234567890abcdef'],
    ['RLO sk-', 'sk-\u202eproj-1234567890abcdef'],
    ['LRI sk-', 'sk-\u2066proj-1234567890abcdef'],
    ['PDI sk-', 'sk-\u2069proj-1234567890abcdef'],
    ['CGJ sk-', 'sk-\u034fproj-1234567890abcdef'],
    ['MVS sk-', 'sk-\u180eproj-1234567890abcdef'],
    ['ALM sk-', 'sk-\u061cproj-1234567890abcdef'],
    ['LS sk-', 'sk-\u2028proj-1234567890abcdef'],
    ['PS sk-', 'sk-\u2029proj-1234567890abcdef'],
    ['VS16 sk-', 'sk-\ufe0fproj-1234567890abcdef'],
    ['MATH sk-', 'sk-\u2061proj-1234567890abcdef'],
    ['LRM AIza', 'AIza\u200eSyD1234567890abcdefghijk'],
    ['RLO ya29', 'ya29.\u202ea0AfH6SMC1234567890abcdef'],
    ['double-split ZWSP Bearer', 'Bea\u200brer\u200bsupersecrettoken12345'],
    ['double-split LF Bearer', 'Bea\nrer\nsupersecrettoken12345'],
    ['double-split CRLF Bearer', 'Bea\r\nrer\r\nsupersecrettoken12345'],
    ['double-split NUL Bearer', 'Bea\x00rer\x00supersecrettoken12345'],
    ['double-split LF+TAB Bearer', 'Bea\n\trer\n\tsupersecrettoken12345'],
    ['mixed LF+TAB sk-', 'sk-\n\tproj-1234567890abcdef'],
    ['mixed TAB+LF sk-', 'sk-\t\nproj-1234567890abcdef'],
    ['mixed SP+LF sk-', 'sk- \nproj-1234567890abcdef'],
    ['mixed LF+TAB AIza', 'AIza\n\tSyD1234567890abcdefghijk'],
  ];

  for (const [label, payload] of smuggledCases) {
    assert.notEqual(
      detectApprovalReceiptJargon(payload),
      null,
      `detectApprovalReceiptJargon must catch ${label}`,
    );
    const res = validateVisualBrief({
      title: '승인 확인',
      blocks: [{
        type: 'approval-receipt',
        headline: '공지 발송',
        targetLabel: '운영 채널',
        previewLines: [payload],
      }],
    });
    assert.equal(res.ok, false, `validateVisualBrief must reject ${label}`);
  }

  for (const benign of [
    'basicinformation123',
    '오후 3시 점검 안내\n  담당: 운영팀',
    '10만토큰: 완료\n  정상 안내',
    '13,579토큰: PG',
    '1. 10만토큰: 완료',
    'desk\n-1234567890abcdef',
    '확인 완료\n비밀번호는 변경하지 않습니다',
  ]) {
    assert.equal(detectApprovalReceiptJargon(benign), null, `benign string must not false-positive: ${benign}`);
  }

  // Linear-time guard against pathological repeated partial Bearer input
  const huge = 'Bea\u200b'.repeat(25000);
  const start = Date.now();
  assert.equal(detectApprovalReceiptJargon(huge), null);
  assert.ok(Date.now() - start < 500, 'smuggling detector must run in linear time on 100KB input');
});
