import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractVisualElementInventory,
  auditVisualDom,
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('extractVisualElementInventory keeps implicit root cardRect in screen space when rectScale !== 1', () => {
  const root = {
    tagName: 'DIV',
    rect: { left: 100, top: 100, width: 200, height: 100 },
    children: [
      { tagName: 'P', textContent: 'Hello World', rect: { left: 110, top: 110, width: 100, height: 20 }, fontSizePx: 14 },
    ],
  };
  const inv = extractVisualElementInventory(root, { cardId: 'C1', rectScale: 0.5 });
  assert.deepEqual(inv.cardRect, {
    left: 100,
    top: 100,
    right: 300,
    bottom: 200,
    width: 200,
    height: 100,
  });

  // Inner element rect is still normalized into 1.0x world/card-local px.
  assert.equal(inv.elements[0].rect.width, 200);

  // Outer collision & alignment against screen-space neighbor cards remain accurate (no double-scaling).
  const domAudit = auditVisualDom(root, {
    cardId: 'C1',
    rectScale: 0.5,
    neighborCardRects: [
      { id: 'C2', rect: { left: 260, top: 100, width: 200, height: 100 } }, // overlaps C1 by 40*100 screen px2
    ],
  });
  const col = domAudit.defects.find((d) => d.code === 'outer_card_collision' && d.otherElementId === 'C2');
  assert.ok(col, 'C1 should collide with C2 in screen space');
  assert.equal(col.overlapPx2, 4000);

  const alignAudit = auditVisualDom(root, {
    cardId: 'C1',
    rectScale: 0.5,
    neighborCardRects: [
      { id: 'C2', rect: { left: 360, top: 105, width: 200, height: 100 } }, // 5px screen = 10px world misalignment
    ],
  });
  const mis = alignAudit.warnings.find((w) => w.code === 'card_misalignment');
  assert.ok(mis, 'C1 and C2 should report 10px world y misalignment without double-scaling C1');
  assert.equal(mis.deltaPx, 10);
});

test('narrative_order_reversed scales screen rects by 1/rectScale when cardWorldRects is absent', () => {
  const cards = [
    { id: 'A', rect: { left: 0, top: 0, width: 100, height: 50 } },
    { id: 'B', rect: { left: 100, top: 50, width: 100, height: 50 } },
    { id: 'C', rect: { left: 50, top: -10, width: 100, height: 50 } }, // world dx=-200, dy=-240 at 0.25x
  ];
  const connectors = [
    { id: 'c1', fromId: 'A', toId: 'B' },
    { id: 'c2', fromId: 'B', toId: 'C' },
  ];
  const res = auditVisualRegionGeometry([], {
    cards,
    connectors,
    rectScale: 0.25,
  });
  const rev = res.defects.find((d) => d.code === 'narrative_order_reversed');
  assert.ok(rev, 'narrative_order_reversed must detect reversal at 0.25x zoom without cardWorldRects');
  assert.equal(rev.dx, -200);
  assert.equal(rev.dy, -240);
});

test('narrative_order_reversed honors singular cardWorldRect and avoids mixed screen/world coords', () => {
  // C is far to the RIGHT of B in world coords (via singular cardWorldRect), even though its screen rect is small.
  const res = auditVisualRegionGeometry(
    { cardId: 'C', cardRect: { left: 10, top: 10, width: 100, height: 50 }, elements: [] },
    {
      cardWorldRect: { x: 1000, y: 100, width: 200, height: 100 },
      cards: [
        { id: 'A', rect: { left: 0, top: 0, width: 100, height: 50 } },
        { id: 'B', rect: { left: 150, top: 50, width: 100, height: 50 } },
      ],
      cardWorldRects: {
        A: { x: 0, y: 0, width: 200, height: 100 },
        B: { x: 300, y: 100, width: 200, height: 100 },
      },
      connectors: [
        { id: 'c1', fromId: 'A', toId: 'B' },
        { id: 'c2', fromId: 'B', toId: 'C' },
      ],
      rectScale: 0.5,
    },
  );
  assert.equal(
    res.defects.some((d) => d.code === 'narrative_order_reversed'),
    false,
    'forward B->C flow using singular cardWorldRect must NOT be flagged as reversed',
  );
});
