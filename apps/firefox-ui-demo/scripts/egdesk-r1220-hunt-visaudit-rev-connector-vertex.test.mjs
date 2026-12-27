import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('valid pathPoints vertex inside a card is still detected even when adjacent vertices are invalid', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 0, top: 100, width: 100, height: 80 } },
      { id: 'B', rect: { left: 400, top: 100, width: 100, height: 80 } },
      { id: 'M', rect: { left: 200, top: 100, width: 100, height: 80 } },
    ],
    connectors: [
      { id: 'c_inside_first', fromId: 'A', toId: 'B', pathPoints: [{ x: 250, y: 140 }, { x: NaN, y: NaN }, { x: 400, y: 140 }] },
      { id: 'c_both_inside', fromId: 'A', toId: 'B', pathPoints: [{ x: 240, y: 140 }, { x: null, y: null }, { x: 260, y: 140 }] },
      { id: 'c_isolated_inside', fromId: 'A', toId: 'B', pathPoints: [{ x: 100, y: 140 }, { x: NaN, y: 0 }, { x: 250, y: 140 }, { x: null, y: null }, { x: 400, y: 140 }] },
    ],
  });
  const ids = new Set(res.defects.filter((d) => d.code === 'connector_crosses_card' && d.otherElementId === 'M').map((d) => d.elementId));
  assert.ok(ids.has('c_inside_first'), 'c_inside_first valid vertex inside M must be detected');
  assert.ok(ids.has('c_both_inside'), 'c_both_inside valid vertices inside M must be detected');
  assert.ok(ids.has('c_isolated_inside'), 'c_isolated_inside isolated valid vertex inside M must be detected');
});
