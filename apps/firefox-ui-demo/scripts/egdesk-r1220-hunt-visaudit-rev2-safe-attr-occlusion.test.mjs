import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('isOccludedPillEntry checks remaining fields when attrs throws', () => {
  const pill = {
    id: 'p_occ_dataset',
    rect: { left: 10, top: 10, width: 40, height: 20 },
    get attrs() {
      throw new TypeError("can't access dead object");
    },
    dataset: { pillOccluded: '1' },
  };
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'C1', rect: { left: 0, top: 0, width: 120, height: 100 } }],
    connectorPills: [pill],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'connector_pill_collision' && d.elementId === 'p_occ_dataset'),
    false,
    'throwing rawPill.attrs must not prevent checking rawPill.dataset.pillOccluded',
  );
});

test('isOccludedPillEntry still checks data-connector-occluded when el.attrs or el.dataset throws', () => {
  const pillAttrsThrow = {
    id: 'p_occ_el_attrs',
    rect: { left: 10, top: 10, width: 40, height: 20 },
    el: {
      getAttribute(name) {
        return name === 'data-connector-occluded' ? 'true' : null;
      },
      get attrs() {
        throw new TypeError("can't access dead object");
      },
    },
  };
  const pillDatasetThrow = {
    id: 'p_occ_el_ds',
    rect: { left: 10, top: 40, width: 40, height: 20 },
    el: {
      getAttribute(name) {
        return name === 'data-connector-occluded' ? 'true' : null;
      },
      get dataset() {
        throw new TypeError("can't access dead object");
      },
    },
  };
  const res = auditVisualRegionGeometry([], {
    cards: [{ id: 'C1', rect: { left: 0, top: 0, width: 120, height: 100 } }],
    connectorPills: [pillAttrsThrow, pillDatasetThrow],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'connector_pill_collision'),
    false,
    'throwing el.attrs or el.dataset fallback in safeGetAttr must not abort second attribute check',
  );
});
