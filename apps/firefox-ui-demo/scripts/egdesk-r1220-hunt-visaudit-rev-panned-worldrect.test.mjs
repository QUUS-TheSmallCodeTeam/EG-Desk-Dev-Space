import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('panned canvas with singular cardWorldRect and no other cardWorldRects does not trigger false narrative_order_reversed', () => {
  const res = auditVisualRegionGeometry(
    { cardId: 'C', cardRect: { left: 2500, top: 50, width: 100, height: 50 }, elements: [] },
    {
      cardWorldRect: { x: 1000, y: 100, width: 200, height: 100 },
      cards: [
        { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
        { id: 'B', rect: { left: 2150, top: 50, width: 100, height: 50 } },
      ],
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
    'forward A->B->C on panned canvas without cardWorldRects must not mix world and screen coords',
  );
});

test('panned canvas with cardWorldRects containing only root card C does not mix world and screen coords', () => {
  const res = auditVisualRegionGeometry(
    { cardId: 'C', cardRect: { left: 2500, top: 50, width: 100, height: 50 }, elements: [] },
    {
      cardWorldRect: { x: 1000, y: 100, width: 200, height: 100 },
      cardWorldRects: new Map([['C', { x: 1000, y: 100, width: 200, height: 100 }]]),
      cards: [
        { id: 'A', rect: { left: 2000, top: 50, width: 100, height: 50 } },
        { id: 'B', rect: { left: 2150, top: 50, width: 100, height: 50 } },
      ],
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
    'cardWorldRects containing only C must not mix world coords of C with screen coords of A and B',
  );
});
