import test from 'node:test';
import assert from 'node:assert/strict';

import { BRIEFING_CATALOG } from './egdesk-briefing-catalog.mjs';
import {
  buildGuide,
  normalizeSkeletonDto,
  recordedBefore,
  splitByPeriod,
  validateFill,
} from './egdesk-briefing-skeleton.mjs';

test('normalizeSkeletonDto rejects non-string partRef.component and mismatched coverage modes', () => {
  const materials = [
    { alias: 'M1', title: '문서 A', text: '내용 A', at: '2026-11-01', status: 'done' },
    { alias: 'M2', title: '문서 B', text: '내용 B', at: '2026-11-02', status: 'done' },
  ];
  const cards = [{ alias: 'T1', label: '문서 A' }];

  // Array/object component must not pass via RegExp.exec string coercion
  const nonStringComp = normalizeSkeletonDto({
    stage: 'order',
    request: '정리해줘',
    materials,
    cards,
    questions: [{
      kind: 'before',
      first: { part: 'P1', trait: 'single', materials: ['M1'], component: ['reuse_T1'] },
      second: { part: 'P2', trait: 'single', materials: ['M2'], component: 'result_text' },
    }],
  });
  assert.equal(nonStringComp, null, 'array component must be rejected');

  // Coverage stage 'stated' without board has no quoted materials in the prompt and must be rejected
  const statedWithoutBoard = normalizeSkeletonDto({
    stage: 'coverage',
    request: '정리해줘',
    materials,
    cards: [],
    questions: [{ kind: 'stated', fact: 'F1', text: '정리했습니다.' }],
  });
  assert.equal(statedWithoutBoard, null, 'stated without board must be rejected');

  // Coverage stage must not mix board-level covers with per-fact onboard
  const board = [{ text: '요약', shown: [{ label: '카드', text: '내용' }] }];
  const mixedCoverage = normalizeSkeletonDto({
    stage: 'coverage',
    request: '정리해줘',
    materials,
    cards: [],
    board,
    questions: [
      { kind: 'onboard', fact: 'F1', text: '내용 A' },
      { kind: 'covers', board },
    ],
  });
  assert.equal(mixedCoverage, null, 'mixed onboard + covers in coverage stage must be rejected');
});

test('recordedBefore returns null instead of throwing when a part references an unknown material alias', () => {
  const scene = {
    materials: [{ alias: 'M1', at: '2026-11-01', open: false, links: [] }],
    parts: [],
  };
  assert.equal(recordedBefore({ id: 'P1', materials: ['M9'] }, { id: 'P2', materials: ['M1'] }, scene), null);
  assert.equal(recordedBefore({ id: 'P1', materials: ['M1'] }, { id: 'P2', materials: ['M9'] }, scene), null);
});

test('validateFill catches throwing getters/proxies in untrusted replies instead of throwing', () => {
  const guide = buildGuide(
    [{ id: 'P1', trait: 'single', materials: ['M1'], component: 'result_text', reuse: [], creates: 'N1', emphasis: 'spotlight' }],
    { catalog: BRIEFING_CATALOG, targets: [] },
  );
  const trap = new Proxy({}, {
    get() { throw new Error('getter trap'); },
    ownKeys() { throw new Error('ownKeys trap'); },
  });
  assert.deepEqual(validateFill(guide, trap), { ok: false, reason: 'not-an-object' });
});

test('splitByPeriod returns empty array for empty input and never emits empty chunks for max < 2', () => {
  assert.deepEqual(splitByPeriod([], 6), []);
  const items = [{ at: '2026-01-01' }, { at: '2026-01-02' }, { at: '2026-01-03' }];
  for (const badMax of [1, 0, -3, NaN]) {
    const chunks = splitByPeriod(items, badMax);
    assert.ok(chunks.length >= 1, `max=${badMax} must return chunks`);
    assert.ok(chunks.every(c => c.length >= 1), `max=${badMax} must not emit empty chunks`);
    assert.equal(chunks.flat().length, items.length);
  }
});
