import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeSkeletonDto } from './egdesk-briefing-skeleton.mjs';

test('normalizeSkeletonDto rejects array and toString coercion traps on every RegExp-validated field', () => {
  const materials = [
    { alias: 'M1', title: '문서 A', text: '내용 A', at: '2026-11-01', status: 'done' },
    { alias: 'M2', title: '문서 B', text: '내용 B', at: '2026-11-02', status: 'done' },
  ];
  const cards = [{ alias: 'T1', label: '문서 A' }];
  const board = [{ text: '요약', shown: [{ label: '카드', text: '내용' }] }];

  const cases = [
    ['materials[0].alias array', {
      stage: 'place',
      request: '정리해줘',
      materials: [{ ...materials[0], alias: ['M1'] }],
      cards: [],
      questions: [{ kind: 'several' }],
    }],
    ['materials[0].at array', {
      stage: 'place',
      request: '정리해줘',
      materials: [{ ...materials[0], at: ['2026-11-01'] }],
      cards: [],
      questions: [{ kind: 'several' }],
    }],
    ['cards[0].alias array', {
      stage: 'place',
      request: '정리해줘',
      materials,
      cards: [{ alias: ['T1'], label: '문서 A' }],
      questions: [{ kind: 'several' }],
    }],
    ['partRef.part array', {
      stage: 'order',
      request: '정리해줘',
      materials,
      cards,
      questions: [{
        kind: 'before',
        first: { part: ['P1'], trait: 'single', materials: ['M1'], component: 'reuse_T1' },
        second: { part: 'P2', trait: 'single', materials: ['M2'], component: 'result_text' },
      }],
    }],
    ['aspect q.part array', {
      stage: 'fit',
      request: '정리해줘',
      materials,
      cards: [],
      questions: [{ kind: 'aspect', part: ['P1'], materials: ['M1', 'M2'] }],
    }],
    ['slot q.part array', {
      stage: 'fill_check',
      request: '정리해줘',
      materials,
      cards: [],
      questions: [{ kind: 'slot', part: ['P1'], row: 1, text: '내용 A', material: 'M1' }],
    }],
    ['step q.part array', {
      stage: 'fill_check',
      request: '정리해줘',
      materials,
      cards: [],
      questions: [{ kind: 'step', part: ['P1'], text: '설명', shown: [{ label: '카드', text: '내용' }] }],
    }],
    ['onboard q.fact array', {
      stage: 'coverage',
      request: '정리해줘',
      materials,
      cards: [],
      board,
      questions: [{ kind: 'onboard', fact: ['F1'], text: '내용 A' }],
    }],
    ['stated q.fact array', {
      stage: 'coverage',
      request: '정리해줘',
      materials,
      cards: [],
      board,
      questions: [
        { kind: 'onboard', fact: 'F1', text: '내용 A' },
        { kind: 'stated', fact: ['F2'], text: '정리했습니다.' },
      ],
    }],
    ['custom toString object alias', {
      stage: 'place',
      request: '정리해줘',
      materials: [{ ...materials[0], alias: { toString: () => 'M1' } }],
      cards: [],
      questions: [{ kind: 'several' }],
    }],
  ];

  for (const [label, dto] of cases) {
    assert.equal(normalizeSkeletonDto(dto), null, `must reject non-string coercion for ${label}`);
  }
});
