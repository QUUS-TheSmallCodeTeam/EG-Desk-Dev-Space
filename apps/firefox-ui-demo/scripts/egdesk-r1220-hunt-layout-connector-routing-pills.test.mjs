import test from 'node:test';
import assert from 'node:assert/strict';
import {
  layoutConnectorLabelPills,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

test('layoutConnectorLabelPills handles null input, non-string labels, and more than 9 co-located pills without stacking', () => {
  assert.equal(layoutConnectorLabelPills(null).size, 0);

  const nonString = layoutConnectorLabelPills([
    { id: 'c1', label: 12345, midpoint: { x: 100, y: 100 } },
    { id: 'c2', label: 'hello', midpoint: { x: 100, y: 100 } },
  ]);
  assert.notEqual(nonString.get('c1').y, nonString.get('c2').y, 'numeric label must not produce NaN width and disable collision avoidance');

  const many = Array.from({ length: 12 }, (_, i) => ({
    id: `c${i}`,
    label: `Label ${i}`,
    midpoint: { x: 200, y: 200 },
  }));
  const laid = layoutConnectorLabelPills(many);
  assert.equal(laid.size, 12);
  const coords = [...laid.values()];
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = i + 1; j < coords.length; j += 1) {
      assert.ok(Math.abs(coords[i].y - coords[j].y) >= 44, `pills ${i} and ${j} must not stack (${coords[i].y} vs ${coords[j].y})`);
    }
  }
});
