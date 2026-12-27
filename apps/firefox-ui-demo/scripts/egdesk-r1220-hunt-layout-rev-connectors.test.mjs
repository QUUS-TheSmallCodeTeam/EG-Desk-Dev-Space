import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeConnectorEndpoint,
  layoutConnectorLabelPills,
  createCanvasConnectorStore,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

test('normalizeConnectorEndpoint falls back to valid raw.type when raw.kind is empty or invalid, while preserving explicit valid raw.kind', () => {
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'f1', kind: 'BOGUS', type: 'frame' }), { kind: 'frame', id: 'f1', side: null });
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'f1', kind: '', type: 'frame' }), { kind: 'frame', id: 'f1', side: null });
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'c1', kind: 'card', type: 'frame' }), { kind: 'card', id: 'c1', side: null });
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'f2', kind: 'BOGUS', type: 'BOGUS' }, 'frame'), { kind: 'frame', id: 'f2', side: null });
});

test('createCanvasConnectorStore.addConnector trims whitespace id so it merges into existing endpoints instead of creating whitespace-id duplicates', () => {
  const store = createCanvasConnectorStore({ now: () => 3000 });
  const first = store.addConnector({ id: 'c1', from: 'card-a', to: 'card-b', label: 'ok', state: 'done' });
  assert.equal(first.ok, true);

  const second = store.addConnector({ id: '   ', from: 'card-a', to: 'card-b', state: 'BOGUS' });
  assert.equal(second.ok, true);
  assert.equal(second.updated, true);
  assert.equal(store.size(), 1);
  assert.equal(second.connector.id, 'c1');
  assert.equal(second.connector.state, 'done');

  const brandNew = store.addConnector({ id: '   ', from: 'card-c', to: 'card-d', label: 'new' });
  assert.equal(brandNew.ok, true);
  assert.ok(brandNew.connector.id.trim().length > 0 && brandNew.connector.id !== '   ');
});

test('layoutConnectorLabelPills guards null-prototype/throwing labels, rejects false/0/whitespace labels, and skips overflowing midpoints', () => {
  const throwingLabel = { toString() { throw new Error('boom'); } };
  const laid = layoutConnectorLabelPills([
    { id: 'c-null-proto', label: Object.create(null), midpoint: { x: 100, y: 100 } },
    { id: 'c-throw', label: throwingLabel, midpoint: { x: 100, y: 100 } },
    { id: 'c-false', label: false, midpoint: { x: 100, y: 100 } },
    { id: 'c-zero', label: 0, midpoint: { x: 100, y: 100 } },
    { id: 'c-ws', label: '   ', midpoint: { x: 100, y: 100 } },
    { id: 'c-overflow', label: 'hi', midpoint: { x: 1e308, y: 1e308 } },
    { id: 'c-valid', label: '유효 라벨', midpoint: { x: 200, y: 200 } },
  ]);

  assert.deepEqual([...laid.keys()], ['c-valid']);
  assert.deepEqual(laid.get('c-valid'), { x: 200, y: 200 });
});
