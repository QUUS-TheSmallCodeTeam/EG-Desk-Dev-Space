import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planStorylineSequenceLayout,
  planJointCardCollisionRepair,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

function overlapArea(a, b) {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

test('planStorylineSequenceLayout hub-and-spoke has 0px^2 pairwise overlap even with mixed large and small spokes across multiple rings', () => {
  const items = [{ id: 'hub', width: 400, height: 240 }];
  for (let i = 1; i <= 8; i += 1) items.push({ id: `big-${i}`, width: 3500, height: 2500 });
  for (let i = 1; i <= 8; i += 1) items.push({ id: `small-${i}`, width: 120, height: 80 });

  const plan = planStorylineSequenceLayout({ items, pattern: 'hub-and-spoke', gap: 48 });
  assert.equal(plan.ok, true);
  assert.equal(plan.placements.length, items.length);

  let pairwiseOverlap = 0;
  for (let i = 0; i < plan.placements.length; i += 1) {
    const a = plan.placements[i];
    const fa = { x: a.x, y: a.y - 32, width: a.width, height: a.height + 32 };
    for (let j = i + 1; j < plan.placements.length; j += 1) {
      const b = plan.placements[j];
      const fb = { x: b.x, y: b.y - 32, width: b.width, height: b.height + 32 };
      pairwiseOverlap += overlapArea(fa, fb);
    }
  }
  assert.equal(pairwiseOverlap, 0, 'no two hub-and-spoke footprints may overlap');
  assert.equal(plan.overlapPx2, 0);
});

test('planJointCardCollisionRepair preserves positive width/height for sub-pixel inputs and honors bounds after Phase 5 fallback', () => {
  const tiny = planJointCardCollisionRepair([
    { id: 'c1', x: 0, y: 0, width: 0.3, height: 0.3 },
    { id: 'c2', x: 0, y: 0, width: 100, height: 100 },
  ]);
  assert.equal(tiny.ok, true);
  for (const p of tiny.placements) {
    assert.ok(p.width >= 1 && p.height >= 1, `placement ${p.id} must keep positive size, got ${p.width}x${p.height}`);
  }

  const stacked = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, x: 100, y: 100, width: 200, height: 120 }));
  const repaired = planJointCardCollisionRepair(stacked, {
    maxIterations: 1,
    bounds: { left: 50, top: 50, right: 2000, bottom: 2000 },
  });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.residualCollisions, 0);
  const minFpX = Math.min(...repaired.placements.map(p => p.x));
  const minFpY = Math.min(...repaired.placements.map(p => p.y - 32));
  assert.ok(minFpX >= 50, `min footprint x (${minFpX}) must stay >= bounds.left (50)`);
  assert.ok(minFpY >= 50, `min footprint y (${minFpY}) must stay >= bounds.top (50)`);
});
