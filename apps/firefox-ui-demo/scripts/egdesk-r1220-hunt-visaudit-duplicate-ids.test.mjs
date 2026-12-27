import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
  selectBalancedVisualElements,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('duplicate element IDs across cards do not suppress overlap or corrupt parent/leaf checks', () => {
  // Case A: C1.E2 is child of C1.E1; C2.E1 shares id "E1" and genuinely overlaps C1.E2.
  const overlapRes = auditVisualRegionGeometry([
    { id: 'E1', cardId: 'C1', role: 'diagram-node', rect: { left: 0, top: 0, width: 200, height: 100 } },
    { id: 'E2', cardId: 'C1', role: 'svg-text', text: 'Card1', parentId: 'E1', ancestors: ['E1'], rect: { left: 10, top: 10, width: 80, height: 20 } },
    { id: 'E1', cardId: 'C2', role: 'diagram-node', rect: { left: 15, top: 10, width: 100, height: 50 } },
  ]);
  const c1e2VsC2e1 = overlapRes.defects.filter(
    (d) => d.code === 'inner_element_overlap' && ((d.elementId === 'E2' && d.otherElementId === 'E1') || (d.elementId === 'E1' && d.otherElementId === 'E2')),
  );
  assert.equal(c1e2VsC2e1.length, 1, 'C1.E2 overlapping C2.E1 must NOT be suppressed by duplicate id E1');
  const falseOverflow = overlapRes.defects.filter((d) => d.code === 'text_overflow_parent' && d.elementId === 'E2');
  assert.equal(falseOverflow.length, 0, 'C1.E2 fits inside C1.E1 and must NOT be checked against C2.E1');

  // Case B: C1.E2 overflows C1.E1, while C2.E1 is much larger with the same id "E1".
  const overflowRes = auditVisualRegionGeometry([
    { id: 'E1', cardId: 'C1', role: 'diagram-node', rect: { left: 0, top: 0, width: 50, height: 30 } },
    { id: 'E2', cardId: 'C1', role: 'svg-text', text: 'Very Long Text', parentId: 'E1', ancestors: ['E1'], rect: { left: 0, top: 0, width: 200, height: 20 } },
    { id: 'E1', cardId: 'C2', role: 'diagram-node', rect: { left: 0, top: 0, width: 500, height: 500 } },
  ]);
  assert.ok(
    overflowRes.defects.some((d) => d.code === 'text_overflow_parent' && d.elementId === 'E2' && d.cardId === 'C1'),
    'C1.E2 overflowing C1.E1 must NOT be masked by larger C2.E1',
  );

  // Case C: C1.E1 is an empty leaf table-cell, while C2.E1 has a text child C2.E2.
  const emptyRes = auditVisualRegionGeometry([
    { id: 'E1', cardId: 'C1', role: 'table-cell', text: '', rect: { left: 0, top: 0, width: 100, height: 30 } },
    { id: 'E1', cardId: 'C2', role: 'diagram-node', text: '', rect: { left: 300, top: 0, width: 100, height: 60 } },
    { id: 'E2', cardId: 'C2', role: 'svg-text', text: 'Real', parentId: 'E1', ancestors: ['E1'], rect: { left: 310, top: 10, width: 50, height: 20 } },
  ]);
  assert.ok(
    emptyRes.defects.some((d) => d.code === 'empty_placeholder' && d.elementId === 'E1' && d.cardId === 'C1'),
    'empty leaf C1.E1 must NOT be suppressed by C2.E1 having a text child',
  );
});

test('selectBalancedVisualElements renumber preserves preceding parent when duplicate IDs exist in one group', () => {
  const bal = selectBalancedVisualElements([
    { id: 'X', cardId: 'C1', role: 'diagram-node', rect: { left: 0, top: 0, width: 100, height: 100 } },
    { id: 'Y', cardId: 'C1', role: 'svg-text', text: 'child of first X', parentId: 'X', ancestors: ['X'], rect: { left: 10, top: 10, width: 50, height: 20 } },
    { id: 'X', cardId: 'C1', role: 'diagram-node', rect: { left: 300, top: 0, width: 100, height: 100 } },
  ], { renumber: true });
  assert.equal(bal.elements[0].id, 'E1');
  assert.equal(bal.elements[1].id, 'E2');
  assert.equal(bal.elements[2].id, 'E3');
  assert.equal(bal.elements[1].parentId, 'E1');
  assert.deepEqual(bal.elements[1].ancestors, ['E1']);
});
