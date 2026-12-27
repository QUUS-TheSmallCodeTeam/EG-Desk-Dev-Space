import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('frame_header_overlap repair still shifts when overlapThresholdPx2 > 1', () => {
  const res = auditVisualRegionGeometry([], {
    overlapThresholdPx2: 500,
    cards: [{ id: 'M', rect: { left: 500, top: 335, width: 200, height: 150 } }],
    frameHeaders: [{
      id: 'fh1',
      rect: { left: 500, top: 300, width: 20, height: 40 }, // 20*5 = 100px2 (> 1, < 500)
      memberIds: ['M'],
    }],
  });
  assert.ok(res.defects.some((d) => d.code === 'frame_header_overlap'));
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'M');
  assert.ok(move, 'expected move_card repair suggestion');
  const dist = Math.hypot(move.suggestedGeometry.x - 500, move.suggestedGeometry.y - 335);
  assert.ok(dist > 0, 'move_card must not return a {dx:0,dy:0} noop for frame_header_overlap');
});

test('connector_pill_collision repair still shifts when overlapThresholdPx2 > 1', () => {
  const res = auditVisualRegionGeometry([], {
    overlapThresholdPx2: 500,
    cards: [
      { id: 'A', rect: { left: 0, top: 0, width: 100, height: 100 } },
      { id: 'B', rect: { left: 400, top: 0, width: 100, height: 100 } },
      { id: 'M', rect: { left: 200, top: 100, width: 200, height: 100 } },
    ],
    connectorPills: [
      { id: 'pill1', fromId: 'A', toId: 'B', rect: { left: 200, top: 95, width: 20, height: 10 } }, // 20*5 = 100px2
    ],
  });
  assert.ok(res.defects.some((d) => d.code === 'connector_pill_collision'));
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'M');
  assert.ok(move, 'expected move_card repair suggestion');
  const dist = Math.hypot(move.suggestedGeometry.x - 200, move.suggestedGeometry.y - 100);
  assert.ok(dist > 0, 'move_card must not return a {dx:0,dy:0} noop for connector_pill_collision');
});

test('outer_card_collision shift does not land on a non-endpoint connector pill when overlapThresholdPx2 > 1', () => {
  const res = auditVisualRegionGeometry(
    { cardId: 'C1', cardRect: { left: 100, top: 100, width: 200, height: 100 }, elements: [] },
    {
      overlapThresholdPx2: 500,
      neighborCardRects: [
        { id: 'C2', rect: { left: 250, top: 100, width: 200, height: 100 } },
      ],
      cards: [
        { id: 'X', rect: { left: 800, top: 0, width: 100, height: 100 } },
        { id: 'Y', rect: { left: 800, top: 400, width: 100, height: 100 } },
      ],
      connectorPills: [
        { id: 'pill_trap', fromId: 'X', toId: 'Y', rect: { left: 14, top: 100, width: 20, height: 5 } }, // 100px2 overlap at x=14
      ],
    },
  );
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'C1');
  assert.ok(move, 'expected move_card repair suggestion');
  const g = move.suggestedGeometry;
  const overlapX = Math.min(g.x + g.width, 34) - Math.max(g.x, 14);
  const overlapY = Math.min(g.y + g.height, 105) - Math.max(g.y, 100);
  const pillOverlap = overlapX > 0 && overlapY > 0 ? overlapX * overlapY : 0;
  assert.ok(pillOverlap <= 1, `shifted card must avoid pill_trap (overlap=${pillOverlap}px2)`);
});
