import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('connector pathPoints reject null/empty/boolean coordinates instead of coercing to (0,0)', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 10, top: 10, width: 100, height: 80 } },
      { id: 'B', rect: { left: 300, top: 10, width: 100, height: 80 } },
      { id: 'C', rect: { left: 200, top: 300, width: 100, height: 80 } },
    ],
    connectors: [
      { id: 'conn_null', fromId: 'B', toId: 'C', pathPoints: [{ x: 350, y: 50 }, { x: null, y: null }, { x: 250, y: 340 }] },
      { id: 'conn_empty', fromId: 'B', toId: 'C', pathPoints: [{ x: 350, y: 50 }, ['', ''], { x: 250, y: 340 }] },
      { id: 'conn_bool', fromId: 'B', toId: 'C', pathPoints: [{ x: 350, y: 50 }, { x: false, y: true }, { x: 250, y: 340 }] },
    ],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'connector_crosses_card' && d.otherElementId === 'A'),
    false,
    'invalid null/empty/boolean pathPoints must not coerce to (0,0) and collide with card A',
  );
});

test('connector pathPoints with invalid middle vertex do not fabricate a straight chord through obstacle card', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 0, top: 100, width: 100, height: 80 } },
      { id: 'B', rect: { left: 400, top: 100, width: 100, height: 80 } },
      { id: 'M', rect: { left: 200, top: 100, width: 100, height: 80 } },
    ],
    connectors: [
      { id: 'c1', fromId: 'A', toId: 'B', pathPoints: [{ x: 100, y: 140 }, { x: 250, y: NaN }, { x: 400, y: 140 }] },
    ],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'connector_crosses_card' && d.otherElementId === 'M'),
    false,
    'dropping an invalid middle vertex must not synthesize a direct segment through card M',
  );
});

test('connector Bezier controlPoint with null coordinates does not pull curve through unrelated card', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 300, top: 300, width: 100, height: 100 } },
      { id: 'B', rect: { left: 500, top: 300, width: 100, height: 100 } },
      { id: 'O', rect: { left: 190, top: 140, width: 120, height: 120 } },
    ],
    connectors: [
      { id: 'c1', fromId: 'A', toId: 'B', controlPoint: { x: null, y: null } },
      { id: 'c2', fromId: 'A', toId: 'B', cp1: { x: null, y: null }, cp2: { x: 450, y: 350 } },
    ],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'connector_crosses_card' && d.otherElementId === 'O'),
    false,
    'null control points must be ignored rather than coerced to (0,0)',
  );
});

test('valid numeric-string pathPoints still detect real crossings', () => {
  const res = auditVisualRegionGeometry([], {
    cards: [
      { id: 'A', rect: { left: 0, top: 100, width: 100, height: 80 } },
      { id: 'B', rect: { left: 400, top: 100, width: 100, height: 80 } },
      { id: 'M', rect: { left: 200, top: 100, width: 100, height: 80 } },
    ],
    connectors: [
      { id: 'c1', fromId: 'A', toId: 'B', pathPoints: [{ x: '100', y: '140' }, { x: 400, y: 140 }] },
    ],
  });
  assert.ok(res.defects.some((d) => d.code === 'connector_crosses_card' && d.otherElementId === 'M'));
});
