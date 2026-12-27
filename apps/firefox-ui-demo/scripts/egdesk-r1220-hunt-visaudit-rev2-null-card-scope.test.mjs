import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('cardId null child prefers cardId null parent over earlier non-null card C2 element with same id', () => {
  const res = auditVisualRegionGeometry([
    { id: 'E1', cardId: 'C2', role: 'diagram-node', rect: { left: 10, top: 10, width: 50, height: 20 } },
    { id: 'E2', cardId: null, role: 'svg-text', text: 'Local child', parentId: 'E1', ancestors: ['E1'], rect: { left: 10, top: 10, width: 120, height: 20 } },
    { id: 'E1', cardId: null, role: 'diagram-node', rect: { left: 0, top: 0, width: 200, height: 100 } },
  ]);
  assert.equal(
    res.defects.some((d) => d.code === 'text_overflow_parent' && d.elementId === 'E2'),
    false,
    'null.E2 fits inside null.E1 and must NOT be hijacked by earlier C2.E1',
  );
  assert.ok(
    res.defects.some((d) => d.code === 'inner_element_overlap' && ((d.elementId === 'E1' && d.otherElementId === 'E2') || (d.elementId === 'E2' && d.otherElementId === 'E1'))),
    'real overlap between C2.E1 and null.E2 must still be reported',
  );
});

test('omitted cardId elements under root inventory.cardId C1 prefer their own group over earlier C2 element', () => {
  const res = auditVisualRegionGeometry({
    cardId: 'C1',
    elements: [
      { id: 'E1', cardId: 'C2', role: 'diagram-node', rect: { left: 10, top: 10, width: 50, height: 20 } },
      { id: 'E2', role: 'svg-text', text: 'Root child', parentId: 'E1', ancestors: ['E1'], rect: { left: 10, top: 10, width: 120, height: 20 } },
      { id: 'E1', role: 'diagram-node', rect: { left: 0, top: 0, width: 200, height: 100 } },
    ],
  });
  assert.equal(
    res.defects.some((d) => d.code === 'text_overflow_parent' && d.elementId === 'E2'),
    false,
    'omitted-cardId E2 must attach to omitted-cardId E1, not earlier C2.E1',
  );
  assert.ok(
    res.defects.some((d) => d.code === 'inner_element_overlap' && ((d.elementId === 'E1' && d.otherElementId === 'E2') || (d.elementId === 'E2' && d.otherElementId === 'E1'))),
    'real overlap between C2.E1 and root E2 must still be reported',
  );
});
