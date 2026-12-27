import test from 'node:test';
import assert from 'node:assert/strict';

import { validateVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

test('approval-receipt rejects control-character smuggled secrets across all preview and header fields', () => {
  const smuggledCases = [
    ['sk- control byte', 'sk-\x00proj-1234567890abcdef'],
    ['AIza control byte', 'AIza\x00SyD1234567890abcdefghijk'],
    ['ya29 control byte', 'ya29.\x00a0AfH6SMC1234567890abcdef'],
    ['Korean secret label control byte', '비밀\x00번호: topsecret99'],
  ];

  for (const [label, payload] of smuggledCases) {
    const res = validateVisualBrief({
      title: '승인 확인',
      blocks: [{
        type: 'approval-receipt',
        headline: '팀 공지 전송',
        targetLabel: '운영 채널',
        previewLines: [payload],
      }],
    });
    assert.equal(res.ok, false, `must reject smuggled secret in previewLines (${label})`);
  }
});

test('approval-receipt rejects secrets and dev jargon in title, approveLabel, and cancelLabel', () => {
  const cases = [
    ['title bearer token', { title: 'Bearer supersecrettoken12345' }],
    ['title dev jargon', { title: 'tool_call_id: call_123' }],
    ['approveLabel secret', { approveLabel: 'sk-1234567890abcdef' }],
    ['cancelLabel secret', { cancelLabel: 'Bearer secret987654321' }],
    ['approveLabel smuggled', { approveLabel: 'sk-\x001234567890abcdef' }],
  ];

  for (const [label, extra] of cases) {
    const res = validateVisualBrief({
      title: '승인 확인',
      blocks: [{
        type: 'approval-receipt',
        headline: '팀 공지 전송',
        targetLabel: '운영 채널',
        previewLines: ['오후 3시에 점검 안내를 발송합니다.'],
        ...extra,
      }],
    });
    assert.equal(res.ok, false, `must reject secret/jargon in ${label}`);
  }

  // Normal plain-language approval-receipt still validates cleanly
  const okRes = validateVisualBrief({
    title: '승인 확인',
    blocks: [{
      type: 'approval-receipt',
      title: '최종 확인',
      headline: '팀 공지 전송',
      targetLabel: '운영 채널',
      previewLines: ['오후 3시에 점검 안내를 발송합니다. 10만토큰: 완료'],
      approveLabel: '승인하고 발송',
      cancelLabel: '취소',
    }],
  });
  assert.equal(okRes.ok, true);
});
