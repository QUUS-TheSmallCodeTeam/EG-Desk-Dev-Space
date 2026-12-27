import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditVisualRegionGeometry,
  selectBalancedVisualElements,
} from '../overlay/resources/EGDeskVisualAudit.sys.mjs';

test('missing parent on C1 never resolves to identically named element on C2', () => {
  const res = auditVisualRegionGeometry([
    { id: 'E2', cardId: 'C1', role: 'svg-text', text: 'Orphan', parentId: 'E1', ancestors: ['E1'], rect: { left: 10, top: 10, width: 120, height: 20 } },
    { id: 'E1', cardId: 'C2', role: 'diagram-node', rect: { left: 10, top: 10, width: 50, height: 20 } },
  ]);
  assert.equal(
    res.defects.some((d) => d.code === 'text_overflow_parent' && d.elementId === 'E2'),
    false,
    'C1.E2 with missing C1.E1 must NOT attach to C2.E1',
  );
  assert.ok(
    res.defects.some((d) => d.code === 'inner_element_overlap'),
    'C1.E2 overlapping C2.E1 must still be reported as inner_element_overlap',
  );
});

test('selectBalancedVisualElements renumber skips self when duplicate IDs exist in one group', () => {
  const bal = selectBalancedVisualElements([
    { id: 'X', cardId: 'C1', role: 'diagram-node', parentId: 'X', ancestors: ['X'], rect: { left: 0, top: 0, width: 100, height: 100 } },
    { id: 'X', cardId: 'C1', role: 'diagram-node', rect: { left: 300, top: 0, width: 100, height: 100 } },
  ], { renumber: true });
  assert.equal(bal.elements[0].id, 'E1');
  assert.equal(bal.elements[1].id, 'E2');
  assert.notEqual(bal.elements[0].parentId, 'E1', 'element must not become its own parent after renumber');
  assert.equal(bal.elements[0].ancestors.includes('E1'), false, 'element must not include itself in ancestors after renumber');
});

test('buildAncestorSets walks past pre-seeded parentId to include grandparent', () => {
  const res = auditVisualRegionGeometry([
    { id: 'G', cardId: 'C1', role: 'artboard-panel', rect: { left: 0, top: 0, width: 300, height: 200 } },
    { id: 'P', cardId: 'C1', role: 'diagram-node', parentId: 'G', rect: { left: 10, top: 10, width: 200, height: 100 } },
    { id: 'C', cardId: 'C1', role: 'svg-text', text: 'Nested', parentId: 'P', rect: { left: 20, top: 20, width: 100, height: 20 } },
  ]);
  assert.equal(
    res.defects.some((d) => d.code === 'inner_element_overlap' && ((d.elementId === 'G' && d.otherElementId === 'C') || (d.elementId === 'C' && d.otherElementId === 'G'))),
    false,
    'grandparent G and grandchild C must NOT be reported as overlapping',
  );
});
