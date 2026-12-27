import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('align_cards uses uniform scaled screen space when cardWorldRects is partial', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
      { id: 'B', rect: { left: 2150, top: 55, width: 100, height: 50 } },
    ],
    cardWorldRects: {
      A: { x: 0, y: 1000, width: 200, height: 100 },
    },
    rectScale: 0.5,
  });
  const mis = res.warnings.find((w) => w.code === 'card_misalignment');
  assert.ok(mis, 'card_misalignment warning must be emitted');
  assert.equal(mis.deltaPx, 10);
  assert.equal(mis.targetCoord, 100);

  const align = res.repairSuggestions.find((s) => s.action === 'align_cards');
  assert.ok(align, 'align_cards suggestion must be emitted');
  assert.equal(align.targetCoord, mis.targetCoord, 'align_cards targetCoord must match warning targetCoord');
  assert.deepEqual(align.args.placements[0], {
    cardId: 'B',
    x: 4300,
    y: 100,
    width: 200,
    height: 100,
  });
});

test('invalid truthy cardWorldRects[root] falls back to valid cardWorldRect for detection and repair', () => {
  const res = auditVisualRegionGeometry(
    { cardId: 'C', cardRect: { left: 2000, top: 50, width: 100, height: 50 }, elements: [] },
    {
      cardWorldRect: { x: 0, y: 100, width: 200, height: 100 },
      cardWorldRects: {
        C: { x: NaN, y: 100, width: 0, height: 0 },
        A: { x: 250, y: 106, width: 200, height: 100 },
      },
      cards: [
        { id: 'A', rect: { left: 2125, top: 53, width: 100, height: 50 } },
      ],
    },
  );
  const mis = res.warnings.find((w) => w.code === 'card_misalignment');
  assert.ok(mis, 'valid cardWorldRect fallback must preserve world-space misalignment detection');
  assert.equal(mis.deltaPx, 6);

  const align = res.repairSuggestions.find((s) => s.action === 'align_cards');
  assert.ok(align, 'align_cards suggestion must be emitted');
  assert.equal(align.targetCoord, 100);
  const placement = align.args.placements[0];
  assert.equal(placement.y, 100);
  assert.equal(placement.width, 200);
  assert.equal(placement.height, 100);
});
