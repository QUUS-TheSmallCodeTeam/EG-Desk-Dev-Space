import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('connector pill and connector with throwing el.getAttribute do not crash auditVisualRegionGeometry', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'C1', rect: { left: 0, top: 0, width: 120, height: 100 } },
      { id: 'C2', rect: { left: 260, top: 0, width: 120, height: 100 } },
    ],
    connectorPills: [
      {
        id: 'p_dead',
        rect: { left: 10, top: 10, width: 40, height: 20 },
        el: { getAttribute() { throw new Error('dead object'); } },
      },
      {
        id: 'p_occluded',
        rect: { left: 10, top: 40, width: 40, height: 20 },
        el: { getAttribute(name) { return name === 'data-pill-occluded' ? '1' : null; } },
      },
    ],
    connectors: [
      {
        id: 'conn_dead',
        fromId: 'C1',
        toId: 'C2',
        el: { getAttribute() { throw new Error('dead object'); } },
      },
    ],
  });
  assert.ok(
    res.defects.some((d) => d.code === 'connector_pill_collision' && d.elementId === 'p_dead' && d.otherElementId === 'C1'),
    'throwing pill wrapper should be treated as non-occluded rather than aborting audit',
  );
  assert.equal(
    res.defects.some((d) => d.code === 'connector_pill_collision' && d.elementId === 'p_occluded'),
    false,
    'occluded pill must still be ignored',
  );
});
