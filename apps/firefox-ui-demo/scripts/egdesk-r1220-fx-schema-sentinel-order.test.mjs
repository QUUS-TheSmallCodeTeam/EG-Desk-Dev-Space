import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

// Invariant: a secret or approval-jargon token that is split by invisible characters, combining marks,
// spaces and line separators in ANY order must still be detected, and ordinary multi-line text with the
// same characters must stay unflagged. Spaces that touch a line separator have to be looked up through
// the invisible characters that stand between them and the separator.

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

// Characters that are invisible or zero-width to a reader, in the classes the scan treats as sentinels.
const SENTINELS = [
  '\u200b', // zero width space (Cf)
  '\u200c', // zero width non-joiner (Cf)
  '\u200d', // zero width joiner (Cf)
  '\u2060', // word joiner (Cf)
  '\ufeff', // byte order mark (Cf)
  '\ufe0f', // variation selector 16
  '\u{e0100}', // variation selector supplement
  '\u0301', // combining acute accent (Mn)
  '\u20dd', // combining enclosing circle (Me)
  '\u0000', // NUL
  '\u0001', // control
  '\u007f', // delete
  '\u3164', // hangul filler (Default_Ignorable)
];
const LINE_SEPARATORS = ['\n', '\r', '\r\n', '\u2028', '\u2029', '\u0085'];

// [head, tail]: head + gap + tail spells a forbidden token once the gap is ignored.
const SPLIT_TOKENS = [
  ['Bea', 'rer supersecrettoken12345'],
  ['비밀', '번호: topsecret99'],
  ['AI', 'zaSyA1234567890abcdef123456789'],
  ['func', 'tion_call'],
  ['sk', '-proj-abcdefghijklmnop123456'],
];

// Gap shapes: where the spaces, sentinels and the line separator sit relative to each other.
const gapShapes = (s, l) => [
  ` ${s}${l}${s} `,
  ` ${s}${l} `,
  ` ${l}${s} `,
  ` ${s}${s}${l}${s}${s} `,
  `${s} ${l} ${s}`,
  `\t${s}${l}${s}\t`,
  `  ${s}${l}`,
  `${l}${s}  `,
];

test('fx-schema: spaces separated from a line break by invisible characters no longer hide a split token', () => {
  const missed = [];
  let checked = 0;
  for (const [head, tail] of SPLIT_TOKENS) {
    for (const s of SENTINELS) {
      for (const l of LINE_SEPARATORS) {
        for (const gap of gapShapes(s, l)) {
          const text = `${head}${gap}${tail}`;
          checked += 1;
          if (detectApprovalReceiptJargon(text) === null) {
            missed.push(JSON.stringify(text).slice(0, 80));
          }
        }
      }
    }
  }
  assert.ok(checked > 3000, `matrix too small: ${checked}`);
  assert.deepEqual(missed.slice(0, 10), [], `${missed.length} of ${checked} split tokens were not detected`);
});

test('fx-schema: the exact inputs from the seventh review (ZWSP/NUL/combining mark around a line break) are detected and rejected', () => {
  const inputs = [
    'Bea \u200b\n\u200b rer \u200b\n\u200b supersecrettoken12345',
    'Bea \u0000\n\u0000 rer supersecrettoken12345',
    '비밀 \u200b\n 번호: topsecret99',
    'AI \u200b\n zaSyA1234567890abcdef123456789',
    'func \u200b\n tion_call',
    'Bea \u0301\n\u0301 rer \u0301\n\u0301 supersecrettoken12345',
    'Bea \u0301\n rer supersecrettoken12345',
    '비밀 \u0301\n 번호: topsecret99',
    'AI \u0301\n zaSyA1234567890abcdef123456789',
    'func \u0301\n tion_call',
    'Bea \u0301\r\u0301 rer supersecrettoken12345',
  ];
  for (const text of inputs) {
    assert.notEqual(detectApprovalReceiptJargon(text), null, `not detected: ${JSON.stringify(text)}`);
    for (const field of ['previewLines', 'headline', 'consequence']) {
      const payload = field === 'previewLines' ? [text] : text;
      const res = validateVisualBrief(makeApprovalReceiptBrief({ [field]: payload }));
      assert.equal(res.ok, false, `${field} accepted: ${JSON.stringify(text)}`);
    }
  }
});

test('fx-schema: ordinary multi-line and multilingual text with the same characters stays unflagged', () => {
  const benign = [
    '안녕하세요.\n 요청하신 일정입니다.\n 감사합니다.',
    'Dear team,\r\n  please review the attached plan.\r\n  Thanks',
    'caf\u0065\u0301 menu\n \u0301 notes \n price list',
    'が ぎ\n ぐ げ ご'.normalize('NFD'),
    '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u06a9\u062a\u0627\u0628\n \u0645\u06cc\u200c\u062e\u0648\u0627\u0646\u0645',
    'line one \u200b\n line two \u200b\n line three',
    'Tab\tseparated\t\n values\t here',
    '😀 ok \n 👍 done',
    'Meeting notes: send the report to the team \n and then archive it',
  ];
  for (const text of benign) {
    assert.equal(detectApprovalReceiptJargon(text), null, `false positive: ${JSON.stringify(text)}`);
  }
});

test('fx-schema: the line-break lookup stays linear on long runs of spaces, invisible characters and separators', () => {
  const shapes = [
    ['space + zero width space + LF', ' \u200b\n'],
    ['space + combining mark + LF', ' \u0301\n'],
    ['space + NUL + CRLF', ' \u0000\r\n'],
    ['tab + variation selector + LS', '\t\ufe0f\u2028'],
    ['spaces only', '     '],
  ];
  for (const [name, unit] of shapes) {
    const text = `Bea${unit.repeat(Math.ceil(50000 / unit.length))}x`;
    const start = performance.now();
    detectApprovalReceiptJargon(text);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 400, `${name}: ${elapsed.toFixed(1)}ms for ${text.length} chars`);
  }
});
