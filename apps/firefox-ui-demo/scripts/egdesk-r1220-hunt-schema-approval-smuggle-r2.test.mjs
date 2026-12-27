import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

test('approval-receipt rejects invisible format characters and newline-split smuggled secrets', () => {
  const smuggledCases = [
    ['ZWSP sk-', 'sk-\u200bproj-1234567890abcdef'],
    ['SHY sk-', 'sk-\u00adproj-1234567890abcdef'],
    ['BOM sk-', 'sk-\ufeffproj-1234567890abcdef'],
    ['LF sk-', 'sk-\nproj-1234567890abcdef'],
    ['CR sk-', 'sk-\rproj-1234567890abcdef'],
    ['prefixed LF sk-', 'notice\nsk-\nproj-1234567890abcdef'],
    ['ZWSP Bearer', 'Bea\u200brer supersecrettoken12345'],
    ['LF Bearer word', 'Bea\nrer supersecrettoken12345'],
    ['ZWSP Korean secret label', '비밀\u200b번호: topsecret99'],
    ['LF Korean secret label', '비밀\n번호: topsecret99'],
    ['ZWJ AIza', 'AIza\u200dSyD1234567890abcdefghijk'],
    ['WJ ya29', 'ya29.\u2060a0AfH6SMC1234567890abcdef'],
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

  // Benign multi-line and Gate 120 strings must remain clean
  for (const benign of [
    '오후 3시 점검 안내\n담당: 운영팀',
    '10만토큰: 완료\n정상 안내',
    '13,579토큰: PG',
    'desk\n-1234567890abcdef',
    '확인 완료\n비밀번호는 변경하지 않습니다',
  ]) {
    assert.equal(detectApprovalReceiptJargon(benign), null, `benign string must not false-positive: ${benign}`);
  }
});

test('approval-receipt rejects secrets and jargon placed in block id or requestId', () => {
  const cases = [
    ['block.id sk-', { id: 'sk-1234567890abcdef' }],
    ['block.id AIza', { id: 'AIzaSyD1234567890abcdefghijk' }],
    ['block.id tool_call_id', { id: 'tool_call_id' }],
    ['requestId sk-', { requestId: 'sk-1234567890abcdef' }],
    ['requestId AIza', { requestId: 'AIzaSyD1234567890abcdefghijk' }],
    ['requestId function_call', { requestId: 'function_call' }],
  ];

  for (const [label, extra] of cases) {
    const res = validateVisualBrief({
      title: '승인 확인',
      blocks: [{
        type: 'approval-receipt',
        headline: '공지 발송',
        targetLabel: '운영 채널',
        previewLines: ['일반 내용'],
        ...extra,
      }],
    });
    assert.equal(res.ok, false, `must reject secret/jargon in ${label}`);
  }

  // Standard IDs still pass
  const okRes = validateVisualBrief({
    title: '승인 확인',
    blocks: [{
      id: 'apr-send-notice',
      requestId: 'req-send-notice-01',
      type: 'approval-receipt',
      headline: '공지 발송',
      targetLabel: '운영 채널',
      previewLines: ['일반 내용'],
    }],
  });
  assert.equal(okRes.ok, true);
});
