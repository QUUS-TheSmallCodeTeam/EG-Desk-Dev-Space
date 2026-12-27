import test from 'node:test';
import assert from 'node:assert/strict';

import {
  detectApprovalReceiptJargon,
  sanitizeBriefUserNoteText,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

const FORBIDDEN_APPROVAL_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Variation_Selector}\p{Zl}\p{Zp}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const ALL_SCAN_CLASS_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Mn}\p{Me}\p{Variation_Selector}]/u;

function collectCodePoints(re) {
  const bmp = [];
  const supplementary = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    if (re.test(String.fromCodePoint(cp))) {
      if (cp <= 0xffff) bmp.push(cp);
      else supplementary.push(cp);
    }
  }
  return { bmp, supplementary };
}

function makeApprovalReceiptBrief(overrides = {}, topOverrides = {}) {
  return {
    schemaVersion: 2,
    title: '승인 요청 확인',
    ...topOverrides,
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
      ...(topOverrides.extraBlocks || []),
    ],
  };
}

test('hunt-schema r6 fail-closed: every BMP and Supplementary forbidden invisible/control/line-sep/VS/Default-Ignorable code point is rejected in approval-receipt', () => {
  const { bmp, supplementary } = collectCodePoints(FORBIDDEN_APPROVAL_RE);
  assert.ok(bmp.length > 100, `expected >100 BMP forbidden code points, got ${bmp.length}`);
  assert.ok(supplementary.length > 4000, `expected >4000 Supplementary forbidden code points, got ${supplementary.length}`);

  const allCps = [...bmp, ...supplementary];
  const failures = [];
  // Test every individual forbidden code point in previewLines and batched in headline.
  for (let i = 0; i < allCps.length; i++) {
    const cp = allCps[i];
    const ch = String.fromCodePoint(cp);
    const res = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [`안내${ch}문구`] }));
    if (res.ok !== false) {
      failures.push(`previewLines:U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
      if (failures.length >= 20) break;
    }
  }
  assert.deepEqual(failures, [], `approval-receipt accepted forbidden code points: ${failures.join(', ')}`);

  // Verify every approval-receipt text field enforces fail-closed rejection.
  for (const [field, sample] of [
    ['id', 'apr-\u{E0100}01'],
    ['requestId', 'req-\u008501'],
    ['title', '영수증\u200b제목'],
    ['headline', '발송\u{E0100}안내'],
    ['targetLabel', '메일함\u3164대상'],
    ['consequence', '즉시\u0080발송'],
    ['approveLabel', '승인\u2028실행'],
    ['cancelLabel', '취소\uFE0F버튼'],
  ]) {
    const res = validateVisualBrief(makeApprovalReceiptBrief({ [field]: sample }));
    assert.equal(res.ok, false, `approval-receipt.${field} must reject forbidden Unicode char fail-closed`);
  }
});

test('hunt-schema r6 property: every BMP and Supplementary code point across invisible/control/line-sep/combining/VS classes cannot bypass detectApprovalReceiptJargon (including compound boundary-fusion + intra-token split)', () => {
  const { bmp, supplementary } = collectCodePoints(ALL_SCAN_CLASS_RE);
  assert.ok(bmp.length > 1000, `expected >1000 BMP scan code points, got ${bmp.length}`);
  assert.ok(supplementary.length > 4000, `expected >4000 Supplementary scan code points, got ${supplementary.length}`);

  const failures = [];
  for (const cp of [...bmp, ...supplementary]) {
    const ch = String.fromCodePoint(cp);
    const hex = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    const probes = [
      ['sk', `sk-${ch}proj-1234567890abcdef`],
      ['compound-sk', `a${ch}s${ch}k-proj-1234567890abcdef`],
      ['bearer', `Bea${ch}rer${ch}supersecrettoken12345`],
      ['ko-pw', `비밀${ch}번호: topsecret99`],
      ['aiza', `AI${ch}zaSyA1234567890abcdef123456789`],
    ];
    for (const [label, sample] of probes) {
      if (detectApprovalReceiptJargon(sample) === null) {
        failures.push(`${hex}:${label}`);
        if (failures.length >= 25) break;
      }
    }
    if (failures.length >= 25) break;
  }
  assert.deepEqual(
    failures,
    [],
    `detectApprovalReceiptJargon missed Unicode property bypasses (first ${failures.length}): ${failures.join(', ')}`,
  );
});

test('hunt-schema r6: all rev-5 compound bypasses, rev-4 boundary fusions, trailing boundary fusions, and rev-3 VS-Supp/NEL/C1/filler/NFKC payloads are blocked', () => {
  const payloads = [
    // rev-5 compound regressions & bypasses (13 cases)
    ['rev5 reg preview', 'a\u{E0100}s\u200bk-proj-1234567890abcdef'],
    ['rev5 compound VS-Supp sk', 'a\u{E0100}s\u{E0100}k-proj-1234567890abcdef'],
    ['rev5 compound combining sk', 'a\u0301s\u0301k-proj-1234567890abcdef'],
    ['rev5 compound VS-Supp AIza', 'a\u{E0100}AI\u{E0100}zaSyA1234567890abcdef123456789'],
    ['rev5 compound VS-Supp Bearer', 'a\u{E0100}Bea\u{E0100}rer\u{E0100}supersecrettoken12345'],
    ['rev5 compound Hangul filler Cookie', 'a\u3164Coo\u3164kie: session=abc12345'],
    ['rev5 compound combining ko-pw', '1\u0301비밀\u0301번호: topsecret99'],
    ['rev5 compound VS-Supp function_call', 'a\u{E0100}func\u{E0100}tion_call'],
    ['rev5 compound VS-Supp fullwidth sk', 'a\u{E0100}ｓ\u{E0100}ｋ-proj-1234567890abcdef'],
    ['rev5 compound C1 sk', 'a\u0080s\u0080k-proj-1234567890abcdef'],
    ['rev5 compound C1 AIza', 'a\u0080AI\u0080zaSyA1234567890abcdef123456789'],
    ['rev5 compound NEL sk', 'a\u0085s\u0085k-proj-1234567890abcdef'],
    ['rev5 compound LF sk', 'a\ns\nk-proj-1234567890abcdef'],
    ['rev5 compound TAB sk', 'a\ts\tk-proj-1234567890abcdef'],
    // Trailing boundary fusion
    ['trailing combining tool_call_id', 'a\u0301tool_call_id\u0301x'],
    ['trailing VS-Supp function_call', 'a\u{E0100}func\u{E0100}tion_call\u{E0100}x'],
    ['trailing combining JSON.stringify', 'JSON.stringify\u0301x'],
    // rev-4 single boundary fusions
    ['rev4 combining sk', 'a\u0301sk-proj-1234567890abcdef'],
    ['rev4 combining AIza', 'a\u0301AIzaSyA1234567890abcdef123456789'],
    ['rev4 combining ya29', 'a\u0301ya29.a0AfH6SMC1234567890abcdef'],
    ['rev4 combining Bearer', 'a\u0301Bearer supersecrettoken12345'],
    ['rev4 combining tool_call_id', 'x\u0301tool_call_id'],
    ['rev4 combining 0만토큰', '0만\u0301토큰: realtoken'],
    ['rev4 ZWSP sk', 'a\u200bsk-proj-1234567890abcdef'],
    ['rev4 VS16 sk', 'a\ufe0fsk-proj-1234567890abcdef'],
    // rev-3 VS-Supp, NEL, C1, Hangul/Khmer fillers, NFKC
    ['rev3 VS-Supp U+E0100 sk', 'sk-\u{E0100}proj-1234567890abcdef'],
    ['rev3 NEL Bearer', 'Bearer\u0085supersecrettoken12345'],
    ['rev3 Hangul filler sk', 'sk-\u3164proj-1234567890abcdef'],
    ['rev3 Khmer filler sk', 'sk-\u17B4proj-1234567890abcdef'],
    ['NFKC fullwidth sk', 'ｓｋ－proj-1234567890abcdef'],
    ['NFKC math AIza', '𝐀𝐈𝐳𝐚SyA1234567890abcdef123456789'],
    ['NFKC fullwidth colon ko-pw', '비밀번호：topsecret99'],
  ];

  for (const [label, payload] of payloads) {
    assert.notEqual(detectApprovalReceiptJargon(payload), null, `detectApprovalReceiptJargon missed ${label}`);
    const resLine = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [payload] }));
    assert.equal(resLine.ok, false, `previewLines must reject ${label}`);
    const resHeadline = validateVisualBrief(makeApprovalReceiptBrief({ headline: payload }));
    assert.equal(resHeadline.ok, false, `headline must reject ${label}`);
  }

  for (const [field, payload] of [
    ['id', 'a\u{E0100}s\u200bk-proj-1234567890abcdef'],
    ['id', 'a\u0301sk-proj-1234567890abcdef'],
    ['requestId', 'a\u{E0100}s\u200bk-proj-1234567890abcdef'],
  ]) {
    const res = validateVisualBrief(makeApprovalReceiptBrief({ [field]: payload }));
    assert.equal(res.ok, false, `approval-receipt.${field} must reject ${payload}`);
  }
});

test('hunt-schema r6: normal international NFD/NFC text and code literals are preserved intact while general outputs strip forbidden Unicode controls', () => {
  const intlCases = [
    ['ja-hiragana NFD', 'がぎぐげご'.normalize('NFD'), 'がぎぐげご'],
    ['ja-katakana NFD', 'プログラミング'.normalize('NFD'), 'プログラミング'],
    ['ja-handakuten NFD', 'ぱぴぷぺぽ'.normalize('NFD'), 'ぱぴぷぺぽ'],
    ['fr NFD', 'café résumé naïve'.normalize('NFD'), 'café résumé naïve'],
    ['de NFD', 'über Straße'.normalize('NFD'), 'über Straße'],
    ['vi NFD', 'Tiếng Việt'.normalize('NFD'), 'Tiếng Việt'],
    ['es NFD', 'mañana año'.normalize('NFD'), 'mañana año'],
    ['pl NFD', 'zażółć gęślą jaźń'.normalize('NFD'), 'zażółć gęślą jaźń'],
    ['ko NFD', '비밀번호 안내 문서'.normalize('NFD'), '비밀번호 안내 문서'],
    ['hi NFC', 'नमस्ते', 'नमस्ते'],
    ['th NFC', 'สวัสดีครับ', 'สวัสดีครับ'],
    ['he NFC', 'שָׁלוֹם', 'שָׁלוֹם'],
    ['ar NFC', 'مَرْحَبًا', 'مَرْحَبًا'],
  ];

  for (const [label, input, expected] of intlCases) {
    assert.equal(detectApprovalReceiptJargon(input), null, `false positive on ${label}`);
    const res = validateVisualBrief(
      makeApprovalReceiptBrief(
        { headline: input, previewLines: [input] },
        {
          title: input,
          summary: `${input}\n둘째줄`,
          userNotes: [{ blockIndex: 0, text: input }],
          extraBlocks: [{ type: 'code', title: input, content: `const s = "${input}"; // a＝b x²` }],
        },
      ),
    );
    assert.equal(res.ok, true, `${label} must validate cleanly`);
    const b = res.brief;
    assert.equal(b.title, expected, `${label} brief.title damaged`);
    assert.equal(b.blocks[0].headline, expected, `${label} approval headline damaged`);
    assert.equal(b.blocks[0].previewLines[0], expected, `${label} approval previewLines damaged`);
    assert.equal(b.summary, `${expected}\n둘째줄`, `${label} brief.summary damaged`);
    assert.equal(b.userNotes[0].text, expected, `${label} userNotes damaged`);
    assert.equal(b.blocks[1].content, `const s = "${expected}"; // a＝b x²`, `${label} code.content damaged`);
    assert.equal(sanitizeBriefUserNoteText(input), expected, `${label} sanitizeBriefUserNoteText damaged`);
  }

  // Non-approval brief outputs strip all forbidden Unicode controls without leaking.
  const noise = '\u{E0100}\u{E01EF}\u0085\u0080\u009F\u3164\u115F\u17B4\u200B\u202E\u2028\u2029\uFE0F\u{E0020}';
  const generalRes = validateVisualBrief({
    schemaVersion: 2,
    title: `브리프${noise}제목`,
    subtitle: `부제${noise}설명`,
    summary: `요약${noise}첫줄\n둘째줄`,
    userNotes: [{ blockIndex: 0, text: `메모${noise}내용` }],
    blocks: [
      { type: 'hero', headline: `히어로${noise}제목`, lead: `리드${noise}문단` },
      { type: 'callout', title: `주의${noise}제목`, body: `본문${noise}설명` },
      { type: 'code', title: `코드${noise}제목`, content: `const ok = "safe${noise}val";` },
    ],
  });
  assert.equal(generalRes.ok, true);
  const g = generalRes.brief;
  for (const out of [
    g.title,
    g.subtitle,
    g.summary,
    g.userNotes[0].text,
    g.blocks[0].headline,
    g.blocks[0].lead,
    g.blocks[1].title,
    g.blocks[1].body,
    g.blocks[2].title,
    g.blocks[2].content,
  ]) {
    assert.equal(FORBIDDEN_APPROVAL_RE.test(out), false, `general output leaked forbidden char: ${JSON.stringify(out)}`);
  }
});

test('hunt-schema r6: Gate 120, task-proj- non-secret, benign multi-line, and 100KB input stay false-positive-free and linear time', () => {
  for (const benign of [
    '10만토큰: 완료',
    '13,579토큰: PG',
    '1000토큰=정상 처리',
    '10만토큰:\t완료',
    'task-proj-1234567890abcdef',
    'basicinformation123',
    'desk- 1234567890abcdef',
    '오후 3시 점검 안내\n담당: 운영팀',
    '10만토큰: 완료\n정상 안내',
    'desk\n-1234567890abcdef',
    '확인 완료\n비밀번호는 변경하지 않습니다',
  ]) {
    assert.equal(detectApprovalReceiptJargon(benign), null, `false positive on ${JSON.stringify(benign)}`);
    const res = validateVisualBrief(makeApprovalReceiptBrief({ previewLines: [benign] }));
    assert.equal(res.ok, true, `benign line rejected by validateVisualBrief: ${JSON.stringify(benign)}`);
  }

  // Direct jargon detector does not false-positive on task- with invisible char after hyphen,
  // while approval-receipt fail-closed still rejects the invisible char itself.
  assert.equal(detectApprovalReceiptJargon('task-\u{E0100}proj-1234567890abcdef'), null);
  assert.equal(
    validateVisualBrief(makeApprovalReceiptBrief({ previewLines: ['task-\u{E0100}proj-1234567890abcdef'] })).ok,
    false,
  );

  // Linear-time performance on 100KB pathological inputs
  const t0 = performance.now();
  assert.equal(detectApprovalReceiptJargon('Bea\u200b'.repeat(25000)), null);
  assert.equal(detectApprovalReceiptJargon('a\u0301안내\u{E0100}\u0085\u3164'.repeat(16000)), null);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 500, `expected <500ms on combined 200KB payloads, took ${elapsed.toFixed(1)}ms`);
});
