import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('board-level single-entry cardWorldRects does not mix world and panned screen coords', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
      { id: 'B', rect: { left: 2150, top: 50, width: 100, height: 50 } },
      { id: 'C', rect: { left: 2500, top: 50, width: 100, height: 50 } },
    ],
    cardWorldRects: {
      C: { x: 1000, y: 100, width: 200, height: 100 },
    },
    connectors: [
      { id: 'c1', fromId: 'A', toId: 'B' },
      { id: 'c2', fromId: 'B', toId: 'C' },
    ],
    rectScale: 0.5,
  });
  assert.equal(
    res.defects.some((d) => d.code === 'narrative_order_reversed'),
    false,
    'single-entry cardWorldRects on board-level audit must fall back to uniform scaled screen rects',
  );
});

test('partial cardWorldRects missing card B does not trigger false narrative_order_reversed at 0.5x or 1.0x', () => {
  for (const scale of [0.5, 1]) {
    const res = auditVisualRegionGeometry(
      { cardId: 'C', cardRect: { left: 2500, top: 50, width: 100, height: 50 }, elements: [] },
      {
        cardWorldRect: { x: 1000, y: 100, width: 200, height: 100 },
        cardWorldRects: {
          A: { x: 0, y: 100, width: 200, height: 100 },
        },
        cards: [
          { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
          { id: 'B', rect: { left: 2150, top: 50, width: 100, height: 50 } },
        ],
        connectors: [
          { id: 'c1', fromId: 'A', toId: 'B' },
          { id: 'c2', fromId: 'B', toId: 'C' },
        ],
        rectScale: scale,
      },
    );
    assert.equal(
      res.defects.some((d) => d.code === 'narrative_order_reversed'),
      false,
      `partial cardWorldRects at rectScale=${scale} must not mix world coords with panned screen coords`,
    );
  }
});

test('partial cardWorldRects still detects card_misalignment via uniform scaled screen rects', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
      { id: 'B', rect: { left: 2150, top: 55, width: 100, height: 50 } }, // 5px screen = 10px world y-delta
    ],
    cardWorldRects: {
      A: { x: 0, y: 100, width: 200, height: 100 },
    },
    rectScale: 0.5,
  });
  const mis = res.warnings.find((w) => w.code === 'card_misalignment');
  assert.ok(mis, 'card_misalignment must not be missed when cardWorldRects is partial');
  assert.equal(mis.deltaPx, 10);
});
