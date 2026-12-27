import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('frame_header_overlap move_card repair uses memberCardRects geometry when member is absent from boardCardMap', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'A', rect: { left: 0, top: 0, width: 100, height: 100 } }],
    frameHeaders: [{
      id: 'fh1',
      rect: { left: 500, top: 300, width: 200, height: 40 },
      memberCardRects: [{ id: 'M', rect: { left: 500, top: 320, width: 220, height: 150 } }],
    }],
  });
  assert.ok(res.defects.some((d) => d.code === 'frame_header_overlap' && d.otherElementId === 'M'));
  const move = res.repairSuggestions.find((s) => s.action === 'move_card' && s.cardId === 'M');
  assert.ok(move, 'expected move_card repair suggestion for member M');
  assert.equal(move.suggestedGeometry.width, 220, 'must preserve member width instead of 460 fallback');
  assert.equal(move.suggestedGeometry.height, 150, 'must preserve member height instead of 280 fallback');
  assert.ok(
    move.suggestedGeometry.y >= 376,
    `expected member M shifted below frame header fh1 (y >= 376), got y=${move.suggestedGeometry.y}`,
  );
});
