import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

function makeDeadProxy() {
  return new Proxy({}, {
    get() {
      throw new TypeError("can't access dead object");
    },
  });
}

test('isOccludedPillEntry handles dead-wrapper Proxy and throwing dataset/attrs getters without crashing', () => {
  const throwingDatasetPill = {
    id: 'p_dataset',
    rect: { left: 10, top: 10, width: 40, height: 20 },
    get dataset() {
      throw new TypeError("can't access dead object");
    },
  };
  const deadElPill = {
    id: 'p_dead_proxy',
    rect: { left: 10, top: 40, width: 40, height: 20 },
    el: makeDeadProxy(),
  };
  const deadConnector = {
    id: 'conn_dead_proxy',
    fromId: 'C1',
    toId: 'C2',
    el: makeDeadProxy(),
  };
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'C1', rect: { left: 0, top: 0, width: 120, height: 100 } },
      { id: 'C2', rect: { left: 260, top: 0, width: 120, height: 100 } },
    ],
    connectorPills: [throwingDatasetPill, deadElPill],
    connectors: [deadConnector],
  });
  const pillIds = new Set(res.defects.filter((d) => d.code === 'connector_pill_collision').map((d) => d.elementId));
  assert.ok(pillIds.has('p_dataset'), 'throwing dataset pill should still be checked as non-occluded');
  assert.ok(pillIds.has('p_dead_proxy'), 'dead-proxy pill.el should still be checked as non-occluded');
});
