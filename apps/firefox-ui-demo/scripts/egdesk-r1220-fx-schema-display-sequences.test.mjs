import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  sanitizeBriefUserNoteText,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

// Invariants of the brief text checks:
// 1. Ordinary text in any script is accepted. Joiners that are part of how a script or an emoji is written
//    (emoji ZWJ sequences, variation selector 16 after an emoji, Persian ZWNJ between letters, Hindi ZWJ after a
//    virama) are not treated as hidden characters.
// 2. The same joiners and other invisible, control and line-separator characters anywhere else are still rejected
//    in approval receipts.
// 3. A split forbidden token is found whichever kind of space sits next to the line break.
// 4. Cleaning a long run of any space character takes time proportional to its length.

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

const FIELDS = ['previewLines', 'headline', 'consequence'];
const withField = (field, text) => makeApprovalReceiptBrief({ [field]: field === 'previewLines' ? [text] : text });

test('fx-schema display: joiners that belong to the writing of a script or an emoji are accepted in approval receipts', () => {
  const phrases = [
    '담당자 \u{1F469}\u200D\u{1F4BB} 확인',
    '일정 \u2708\uFE0F 변경',
    'می\u200Cخواهم',
    'क्\u200Dष',
    '팀 \u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466} 공지',
  ];
  for (const phrase of phrases) {
    for (const field of FIELDS) {
      const res = validateVisualBrief(withField(field, phrase));
      assert.equal(res.ok, true, `${field}: ${JSON.stringify(phrase)} -> ${JSON.stringify(res.errors ?? null)}`);
    }
  }
});

test('fx-schema display: the same characters anywhere else, and every other hidden character, are still rejected', () => {
  const rejected = [
    'ab\u200bcd',
    'ab\u2060cd',
    'ab\ufeffcd',
    'a\u200db',
    'a\u200cb',
    'a\ufe0f',
    '한\u200d글',
    '라인\u2028다음',
    '라인\u2029다음',
    '라인\u0085다음',
    '제어\u0000문자',
    '제어\u0001문자',
    '\u3164 빈 글자',
    '이모지 \u{1F469}\u200B\u{1F4BB} 사이 숨김',
  ];
  for (const text of rejected) {
    for (const field of FIELDS) {
      const res = validateVisualBrief(withField(field, text));
      assert.equal(res.ok, false, `${field} accepted: ${JSON.stringify(text)}`);
    }
  }
});

test('fx-schema display: a split token is found whichever space character touches the line break', () => {
  const spaces = [' ', '\u00a0', '\u2002', '\u2003', '\u2009', '\u202f', '\u3000'];
  for (const s of spaces) {
    for (const text of [`func${s}\u0301\n${s}tion_call`, `func${s}\u200b\r\n${s}tion_call`, `func${s}\n${s}tion_call`]) {
      assert.notEqual(detectApprovalReceiptJargon(text), null, `not detected: ${JSON.stringify(text)}`);
    }
  }
});

test('fx-schema display: cleaning a long note made of any space character stays fast', () => {
  for (const space of ['\u00a0', ' ', '\u2003', '\u3000', '\t']) {
    const note = `a${space.repeat(60000)}b`;
    const start = performance.now();
    const cleaned = sanitizeBriefUserNoteText(note);
    const elapsed = performance.now() - start;
    assert.equal(typeof cleaned, 'string');
    assert.ok(elapsed < 250, `${JSON.stringify(space)}: ${elapsed.toFixed(1)}ms`);
  }
});
