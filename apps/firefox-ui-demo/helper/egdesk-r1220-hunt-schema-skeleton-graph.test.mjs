import test from 'node:test';
import assert from 'node:assert/strict';

import {
  enumerateSkeleton,
  fitQuestions,
  materialGroups,
  normalizeMaterials,
  normalizeSkeletonDto,
} from './egdesk-briefing-skeleton.mjs';

test('materialGroups ignores dangling link targets instead of merging unrelated materials', () => {
  const groups = materialGroups([
    { alias: 'M1', title: 'Alpha', links: [{ type: 'follows_from', to: 'M9' }] },
    { alias: 'M2', title: 'Beta', links: [{ type: 'follows_from', to: 'M8' }] },
    { alias: 'M3', title: 'Gamma', links: [{ type: 'follows_from', to: 'M1' }] },
  ]);

  assert.equal(groups.length, 2, 'M1+M3 and M2 must remain separate groups');
  assert.deepEqual(
    groups.map(g => g.map(m => m.alias)),
    [['M1', 'M3'], ['M2']],
  );
});

test('materialGroups handles non-array inputs, missing links, and invalid non-string aliases without looping or throwing', () => {
  assert.deepEqual(materialGroups(null), []);
  const groups = materialGroups([
    { alias: 'M1', title: 'Valid' },
    { alias: NaN, title: 'BadAlias', links: [] },
    { alias: '', title: 'EmptyAlias', links: [] },
  ]);
  assert.deepEqual(groups.map(g => g.map(m => m.alias)), [['M1']]);
});

test('enumerateSkeleton rejects self versionPairs and deduplicates circular supersedes links into one compare part', () => {
  const selfScene = enumerateSkeleton({
    materials: [
      { alias: 'M1', title: '단독 문서', excerpt: '가격 100만원', at: '2026-11-01', status: 'done' },
    ],
    versionPairs: [['M1', 'M1']],
  });
  assert.equal(selfScene.parts.filter(p => p.trait === 'compare').length, 0);
  const fitQ = fitQuestions(selfScene);
  const dto = normalizeSkeletonDto({
    stage: 'fit',
    request: '문서 정리해줘',
    materials: selfScene.materials.map(m => ({ alias: m.alias, title: m.title, text: m.text, at: m.at, status: m.status })),
    cards: [],
    questions: fitQ,
  });
  assert.notEqual(dto, null, 'fit DTO generated from enumerateSkeleton must stay valid');

  const cycleScene = enumerateSkeleton({
    materials: [
      { alias: 'M1', title: '견적서 A', excerpt: '100만원', at: '2026-11-01', status: 'done', links: [{ type: 'supersedes', toAlias: 'M2' }] },
      { alias: 'M2', title: '견적서 B', excerpt: '200만원', at: '2026-11-02', status: 'done', links: [{ type: 'supersedes', toAlias: 'M1' }] },
    ],
    versionPairs: [['M1', 'M2']],
  });
  assert.equal(cycleScene.parts.filter(p => p.trait === 'compare').length, 1, 'circular version links must produce only one compare part');
});

test('normalizeMaterials ignores empty string id and counts only valid YYYY-MM-DD dates for longRange cap', () => {
  const mats = normalizeMaterials([
    { id: '', title: 'First', excerpt: 'a' },
    { id: 'x', title: 'Second', excerpt: 'b', links: [{ type: 'follows_from', to: '' }] },
  ]);
  assert.deepEqual(mats[1].links, [], 'empty string id must not be aliased as a link target');

  const undatedEmptyAt = Array.from({ length: 12 }, (_, i) => ({ title: `무날짜 ${i + 1}`, at: '' }));
  assert.equal(normalizeMaterials(undatedEmptyAt).length, 8, 'empty at strings must not trigger 12-item longRange');

  const undatedInvalidAt = Array.from({ length: 12 }, (_, i) => ({ title: `잘못된날짜 ${i + 1}`, at: 'not-a-date' }));
  assert.equal(normalizeMaterials(undatedInvalidAt).length, 8, 'invalid at strings must not trigger 12-item longRange');
});
