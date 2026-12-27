import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('isOccludedPillEntry checks right-hand property when left-hand getter throws', () => {
  const pills = [
    {
      id: 'p_left_occluded',
      rect: { left: 10, top: 10, width: 40, height: 20 },
      get occluded() {
        throw new TypeError("can't access dead object");
      },
      pillOccluded: true,
    },
    {
      id: 'p_left_data_attr',
      rect: { left: 10, top: 35, width: 40, height: 20 },
      get 'data-pill-occluded'() {
        throw new TypeError("can't access dead object");
      },
      'data-connector-occluded': 'true',
    },
    {
      id: 'p_left_attrs_prop',
      rect: { left: 10, top: 60, width: 40, height: 20 },
      attrs: {
        get 'data-pill-occluded'() {
          throw new TypeError("can't access dead object");
        },
        'data-connector-occluded': 'true',
      },
    },
    {
      id: 'p_left_dataset_prop',
      rect: { left: 10, top: 85, width: 40, height: 20 },
      dataset: {
        get pillOccluded() {
          throw new TypeError("can't access dead object");
        },
        connectorOccluded: 'true',
      },
    },
  ];
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'C1', rect: { left: 0, top: 0, width: 150, height: 150 } }],
    connectorPills: pills,
  });
  assert.deepEqual(
    res.defects.filter((d) => d.code === 'connector_pill_collision').map((d) => d.elementId),
    [],
    'throwing getter on left operand must not skip right-hand occlusion flag',
  );
});
