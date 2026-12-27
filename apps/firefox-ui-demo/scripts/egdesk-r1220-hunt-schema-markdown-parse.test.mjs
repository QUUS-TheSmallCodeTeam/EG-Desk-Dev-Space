import test from 'node:test';
import assert from 'node:assert/strict';

import {
  briefToMarkdown,
  markdownToVisualBrief,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

test('markdownToVisualBrief builds accurate flow graph for Korean and long-prefix node labels', () => {
  const md = [
    '# 한글 흐름도',
    '',
    '```flow',
    '요청 접수 -> 스키마 검증 -> 화면 표시',
    '화면 표시 -> 완료',
    '```',
  ].join('\n');

  const res = markdownToVisualBrief(md);
  assert.equal(res.ok, true, `unexpected errors: ${res.errors?.join(', ')}`);
  const flow = res.brief.blocks.find(b => b.type === 'flow');
  assert.ok(flow, 'expected flow block');
  assert.deepEqual(flow.nodes.map(n => n.label), ['요청 접수', '스키마 검증', '화면 표시', '완료']);

  const labelById = new Map(flow.nodes.map(n => [n.id, n.label]));
  const edgePairs = flow.edges.map(e => `${labelById.get(e.from)} -> ${labelById.get(e.to)}`);
  assert.deepEqual(edgePairs, [
    '요청 접수 -> 스키마 검증',
    '스키마 검증 -> 화면 표시',
    '화면 표시 -> 완료',
  ]);
});

test('markdownToVisualBrief accepts standard 2-column non-KPI tables and tables with sparse headers', () => {
  const mdTwoCol = [
    '# 2열 요약표',
    '',
    '| 항목 | 설명 |',
    '| --- | --- |',
    '| 인증 | 로컬 루프백 전용 |',
    '| 저장 | 원자적 JSON 기록 |',
  ].join('\n');

  const res1 = markdownToVisualBrief(mdTwoCol);
  assert.equal(res1.ok, true, `2-column table should not fail validation: ${res1.errors?.join(', ')}`);
  assert.ok(res1.brief.blocks.length >= 1);

  const mdSparse = [
    '# 헤더 일부 비어 있음',
    '',
    '| 구분 | 설명 |  |',
    '| --- | --- | --- |',
    '| A | 내용 A | 비고 |',
  ].join('\n');

  const res2 = markdownToVisualBrief(mdSparse);
  assert.equal(res2.ok, true, `sparse-header table should not fail validation: ${res2.errors?.join(', ')}`);
});

test('markdownToVisualBrief skips empty-after-sanitizing tasks, quotes, bullets, ordered items, and control-only code blocks', () => {
  const cases = [
    ['empty task', '# 제목\n\n- [x] ** **'],
    ['control-only code', '# 제목\n\n```js\n\u0007\n```'],
    ['empty quote bullet', '# 제목\n\n> - ** **'],
    ['empty h2 bullet', '# 제목\n\n## 메모\n- ** **'],
    ['empty ordered', '# 제목\n\n1. ** **'],
  ];

  for (const [label, md] of cases) {
    const res = markdownToVisualBrief(md);
    assert.equal(res.ok, true, `${label} should produce a valid brief: ${res.errors?.join(', ')}`);
  }
});

test('briefToMarkdown uses fence length longer than any embedded backtick run', () => {
  const rawContent = 'before\n````js\nconst x = 1;\n````\nafter';
  const checked = validateVisualBrief({
    title: '중첩 펜스',
    blocks: [{ type: 'code', language: 'md', content: rawContent }],
  });
  assert.equal(checked.ok, true);

  const exported = briefToMarkdown(checked.brief);
  const roundtrip = markdownToVisualBrief(exported);
  assert.equal(roundtrip.ok, true);
  const codeBlocks = roundtrip.brief.blocks.filter(b => b.type === 'code');
  assert.equal(codeBlocks.length, 1);
  assert.equal(codeBlocks[0].content, rawContent);
});
