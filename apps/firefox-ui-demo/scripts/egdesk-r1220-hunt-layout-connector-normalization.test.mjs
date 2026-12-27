import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeConnectorEndpoint,
  normalizeCanvasConnector,
  sanitizeConnectorLabel,
  createCanvasConnectorStore,
  CANVAS_CONNECTOR_LABEL_MAX_LEN,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

test('normalizeConnectorEndpoint honors explicit card: prefix over frame fallback and applies fallbackKind to untyped objects', () => {
  assert.deepEqual(normalizeConnectorEndpoint('card:c1', 'frame'), { kind: 'card', id: 'c1', side: null });
  assert.deepEqual(normalizeConnectorEndpoint('frame:f1', 'card'), { kind: 'frame', id: 'f1', side: null });
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'ef-99' }, 'frame'), { kind: 'frame', id: 'ef-99', side: null });
  assert.deepEqual(normalizeConnectorEndpoint({ id: 'c1', kind: 'card' }, 'frame'), { kind: 'card', id: 'c1', side: null });

  const conn = normalizeCanvasConnector({ from: { id: 'f1' }, fromKind: 'frame', to: 'card:c2', toKind: 'frame' });
  assert.equal(conn.from.kind, 'frame');
  assert.equal(conn.to.kind, 'card');
});

test('sanitizeConnectorLabel truncates without splitting UTF-16 surrogate pairs', () => {
  const label = `${'a'.repeat(30)}🚀bcde`;
  const sanitized = sanitizeConnectorLabel(label);
  assert.ok(sanitized.length <= CANVAS_CONNECTOR_LABEL_MAX_LEN);
  const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(loneSurrogate.test(sanitized), false, 'must not leave a lone high or low surrogate');
  assert.equal(sanitized, `${'a'.repeat(30)}…`);
});

test('createCanvasConnectorStore.addConnector does not clobber valid existing state/direction/kind with invalid values', () => {
  const store = createCanvasConnectorStore({ now: () => 2000 });
  const added = store.addConnector({
    id: 'c1',
    from: 'card-a',
    to: 'card-b',
    label: '초안',
    state: 'done',
    direction: 'bidirectional',
    kind: 'deliverable',
  });
  assert.equal(added.ok, true);

  const merged = store.addConnector({
    from: 'card-a',
    to: 'card-b',
    state: 'BOGUS_STATE',
    direction: 'BOGUS_DIR',
    kind: 'BOGUS_KIND',
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.updated, true);
  assert.equal(merged.connector.state, 'done');
  assert.equal(merged.connector.direction, 'bidirectional');
  assert.equal(merged.connector.kind, 'deliverable');
});
