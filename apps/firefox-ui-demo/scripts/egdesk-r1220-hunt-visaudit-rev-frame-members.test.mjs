import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('anonymous member_1 across two frames uses the overlapping member rect for repair', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'A', rect: { left: 0, top: 0, width: 100, height: 100 } }],
    frameHeaders: [
      { id: 'fh1', rect: { left: 100, top: 10, width: 200, height: 40 }, memberCardRects: [{ rect: { left: 100, top: 100, width: 200, height: 100 } }] },
      { id: 'fh2', rect: { left: 500, top: 300, width: 200, height: 40 }, memberCardRects: [{ rect: { left: 500, top: 320, width: 220, height: 150 } }] },
    ],
  });
  assert.ok(res.defects.some((d) => d.code === 'frame_header_overlap' && d.elementId === 'fh2'));
  const move = res.repairSuggestions.find((s) => s.action === 'move_card');
  assert.ok(move, 'expected move_card repair suggestion');
  assert.equal(move.suggestedGeometry.width, 220, 'must use fh2 overlapping member rect, not fh1 member_1');
  assert.equal(move.suggestedGeometry.height, 150);
  assert.ok(move.suggestedGeometry.y >= 376, `expected y >= 376 below fh2, got ${move.suggestedGeometry.y}`);
});

test('memberRects overriding memberCardRects with the same id uses the overlapping rect for repair', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'A', rect: { left: 0, top: 0, width: 100, height: 100 } }],
    frameHeaders: [{
      id: 'fh1',
      rect: { left: 500, top: 300, width: 200, height: 40 },
      memberCardRects: [{ id: 'M', rect: { left: 500, top: 400, width: 200, height: 100 } }],
      memberRects: [{ id: 'M', rect: { left: 500, top: 320, width: 220, height: 150 } }],
    }],
  });
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'M');
  assert.ok(move, 'expected move_card repair suggestion for M');
  assert.equal(move.suggestedGeometry.width, 220, 'must use overridden overlapping memberRects geometry');
  assert.equal(move.suggestedGeometry.height, 150);
  assert.ok(move.suggestedGeometry.y >= 376, `expected y >= 376 below fh1, got ${move.suggestedGeometry.y}`);
});

test('frame_header_overlap move_card avoids sibling frame members absent from boardCardMap', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'A', rect: { left: 0, top: 0, width: 100, height: 100 } }],
    frameHeaders: [{
      id: 'fh1',
      rect: { left: 500, top: 300, width: 200, height: 40 },
      memberCardRects: [
        { id: 'M1', rect: { left: 500, top: 320, width: 220, height: 150 } },
        { id: 'M2', rect: { left: 500, top: 380, width: 220, height: 150 } },
      ],
    }],
  });
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'M1');
  assert.ok(move, 'expected move_card repair suggestion for M1');
  const g = move.suggestedGeometry;
  const overlapX = Math.min(g.x + g.width, 720) - Math.max(g.x, 500);
  const overlapY = Math.min(g.y + g.height, 530) - Math.max(g.y, 380);
  const siblingOverlap = overlapX > 0 && overlapY > 0 ? overlapX * overlapY : 0;
  assert.equal(siblingOverlap, 0, `M1 shifted onto sibling M2 (overlap=${siblingOverlap}px2)`);
});
