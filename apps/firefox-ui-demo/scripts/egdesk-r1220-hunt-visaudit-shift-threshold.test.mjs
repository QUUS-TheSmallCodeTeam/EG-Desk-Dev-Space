import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('move_card shift honors custom overlapThresholdPx2 below 0.5 instead of teleporting past distant blockers', () => {
  const res = auditVisualRegionGeometry([], {
    cardRect: { left: 100, top: 100, width: 200, height: 100 },
    overlapThresholdPx2: 0.1,
    neighborCardRects: [
      // Overlaps CARD by 0.2 * 2 = 0.4px2 (above 0.1, below hardcoded 0.5).
      { id: 'C2', rect: { left: 299.8, top: 198, width: 200, height: 100 } },
      // Far away blocker that should NOT affect the local shift around C2.
      { id: 'C3', rect: { left: 2000, top: 100, width: 400, height: 100 } },
    ],
  });
  assert.ok(res.defects.some((d) => d.code === 'outer_card_collision' && d.otherElementId === 'C2'));
  const move = res.repairSuggestions.find((s) => s.action === 'move_card');
  assert.ok(move, 'expected a move_card repair suggestion');
  // Shifting up around C2 is y = 198 - 36 - 100 = 62 (delta 38px) or shifting left to x = 299.8 - 36 - 200 = 64 (delta 36px).
  const dist = Math.hypot(move.suggestedGeometry.x - 100, move.suggestedGeometry.y - 100);
  assert.ok(dist <= 50, `expected local shift around C2 (~36-38px), got (${move.suggestedGeometry.x}, ${move.suggestedGeometry.y}) dist=${dist}`);
});
