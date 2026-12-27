import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createCanvasConnectorStore } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'),
  'utf8',
);

function extractFunction(name, nextMarker) {
  const start = SURFACE_SRC.indexOf(`  function ${name}(`);
  assert.notEqual(start, -1, `must find function ${name}`);
  const end = SURFACE_SRC.indexOf(nextMarker, start + 10);
  assert.notEqual(end, -1, `must find end marker ${nextMarker} after ${name}`);
  return SURFACE_SRC.slice(start, end);
}

function buildBoardConnectorHarness({ connectorStore, cardsById, projection }) {
  const fnConnectors = extractFunction('boardConnectorsForMembers', '  function boardEntityFramesForMembers(');
  const fnSafeSnap = extractFunction('safeLocalBoardSnapshot', '  function serializeAgendaSnapshot(');
  const fnSerialize = extractFunction('serializeAgendaSnapshot', '    // A new Board requires an explicit member set');
  // Close serializeAgendaSnapshot cleanly for standalone evaluation
  const serializeClosed = fnSerialize + '\n    return null;\n  }\n';
  const state = {
    canvasConnectors: connectorStore,
    boards: {
      activeProjectionId: projection.id,
      projections: { [projection.id]: projection },
    },
  };
  const doc = {
    getElementById: (id) => cardsById.get(id) || null,
  };
  const CanvasLayout = {
    pruneCanvasGroups: (groups) => ({ groups }),
  };
  return new Function(
    'state', 'document', 'SurfaceState', 'CanvasLayout', 'RecoveryState', 'cloneJson',
    'serializeCardState', 'serializeShapeState', 'boardGroupsForMembers', 'boardEntityFramesForMembers',
    `${fnConnectors}\n${fnSafeSnap}\n${serializeClosed}\nreturn { boardConnectorsForMembers, restoreBoardConnectors, safeLocalBoardSnapshot, serializeAgendaSnapshot };`,
  )(
    state,
    doc,
    SurfaceState,
    CanvasLayout,
    { storeSafeCopy: (v) => JSON.parse(JSON.stringify(v)) },
    (v) => JSON.parse(JSON.stringify(v)),
    (view) => ({ id: view.id, type: 'widget', geometry: { x: 100, y: 100, width: 320, height: 220 } }),
    (view) => ({ id: view.id, type: 'shape', geometry: { x: 10, y: 10, width: 80, height: 80 } }),
    () => [],
    () => [],
  );
}

function makeRuntimeConnectorAdapter() {
  const raw = createCanvasConnectorStore();
  return {
    list: (filter) => raw.listConnectors(filter),
    add: (spec) => raw.addConnector(spec),
    update: (id, patch) => raw.updateConnector(id, patch),
    remove: (id) => raw.removeConnector(id),
    removeConnectorsForTarget: (kind, id) => raw.removeConnectorsForTarget(kind, id),
    serialize: () => raw.serialize(),
    hydrate: (data) => raw.hydrate(data),
    syncAll: () => {},
  };
}

test('deleting the last board connector (1 -> 0) and saving removes stale canvasConnectors from saved snapshot', () => {
  const store = makeRuntimeConnectorAdapter();
  const savedSource = {
    version: 1,
    savedAt: 1000,
    agenda: { id: 'board-1', title: '보드 1', memberCardIds: ['src-a', 'src-b'], contextBindings: [] },
    cards: [
      { id: 'src-a', type: 'widget', geometry: { x: 10, y: 10, width: 300, height: 200 } },
      { id: 'src-b', type: 'widget', geometry: { x: 400, y: 10, width: 300, height: 200 } },
    ],
    shapes: [],
    canvasConnectors: [
      { id: 'conn-1', from: { kind: 'card', id: 'src-a' }, to: { kind: 'card', id: 'src-b' }, label: '라벨 L', state: 'idle', direction: 'forward', kind: 'causal' },
    ],
  };
  const projection = SurfaceState.planBoardProjection(savedSource, 'proj-1');
  const viewA = projection.idMap['src-a'];
  const viewB = projection.idMap['src-b'];
  const cardsById = new Map([
    [viewA, { id: viewA, isConnected: true }],
    [viewB, { id: viewB, isConnected: true }],
  ]);

  const api = buildBoardConnectorHarness({ connectorStore: store, cardsById, projection });

  // Open board -> restores 1 connector
  api.restoreBoardConnectors(projection);
  assert.equal(store.list().length, 1);

  // User deletes the last connector (1 -> 0)
  const connId = store.list()[0].id;
  assert.equal(store.remove(connId), true);
  assert.equal(store.list().length, 0);

  // Explicit board save -> snapshot must NOT retain the deleted connector
  const rawSnap = api.serializeAgendaSnapshot({ projectionId: projection.id });
  const safeSnap = api.safeLocalBoardSnapshot(rawSnap);
  assert.equal(safeSnap.canvasConnectors, undefined, 'saving after 1->0 delete must clear saved canvasConnectors');

  // Reopen board from saved snapshot -> connector must NOT resurrect
  const reopened = SurfaceState.planBoardProjection(safeSnap, 'proj-2');
  api.restoreBoardConnectors(reopened);
  assert.equal(store.list().length, 0, 'reopening saved board must keep 0 connectors');
});

test('reopening a missing card C does not overwrite live edited label/state on A->B or resurrect deleted A->B', () => {
  const store = makeRuntimeConnectorAdapter();
  const savedSource = {
    version: 1,
    savedAt: 1000,
    agenda: { id: 'board-2', title: '보드 2', memberCardIds: ['src-a', 'src-b', 'src-c'], contextBindings: [] },
    cards: [
      { id: 'src-a', type: 'widget', geometry: { x: 10, y: 10, width: 300, height: 200 } },
      { id: 'src-b', type: 'widget', geometry: { x: 400, y: 10, width: 300, height: 200 } },
      { id: 'src-c', type: 'widget', geometry: { x: 800, y: 10, width: 300, height: 200 } },
    ],
    shapes: [],
    canvasConnectors: [
      { id: 'conn-ab', from: { kind: 'card', id: 'src-a' }, to: { kind: 'card', id: 'src-b' }, label: '라벨 L', state: 'idle', direction: 'forward', kind: 'causal' },
      { id: 'conn-ac', from: { kind: 'card', id: 'src-a' }, to: { kind: 'card', id: 'src-c' }, label: 'C 연결', state: 'idle', direction: 'forward', kind: 'causal' },
    ],
  };
  const projection = SurfaceState.planBoardProjection(savedSource, 'proj-2');
  const viewA = projection.idMap['src-a'];
  const viewB = projection.idMap['src-b'];
  const viewC = projection.idMap['src-c'];
  const cardsById = new Map([
    [viewA, { id: viewA, isConnected: true }],
    [viewB, { id: viewB, isConnected: true }],
    [viewC, { id: viewC, isConnected: true }],
  ]);

  const api = buildBoardConnectorHarness({ connectorStore: store, cardsById, projection });
  api.restoreBoardConnectors(projection);
  assert.equal(store.list().length, 2);

  // User edits A->B label from '라벨 L' to '라벨 M' and state from 'idle' to 'done'
  const connAB = store.list().find(c => c.from.id === viewA && c.to.id === viewB);
  store.update(connAB.id, { label: '라벨 M', state: 'done' });

  // User closes C (which removes A->C) and then reopens missing card C
  store.removeConnectorsForTarget('card', viewC);
  assert.equal(store.list().length, 1);

  // Restoring connectors for the projection must NOT clobber A->B's live label M / state done
  api.restoreBoardConnectors(projection, { onlyForViewIds: new Set([viewC]) });
  const afterAB = store.list().find(c => c.from.id === viewA && c.to.id === viewB);
  const afterAC = store.list().find(c => c.from.id === viewA && c.to.id === viewC);
  assert.ok(afterAC, 'connector involving reopened card C must be restored');
  assert.equal(afterAB.label, '라벨 M', 'live edited label M on A->B must not be overwritten by stale saved label L');
  assert.equal(afterAB.state, 'done', 'live state done on A->B must not be overwritten by stale saved idle');

  // Even without onlyForViewIds, an existing live A->B connector must not be overwritten by stale saved label L
  api.restoreBoardConnectors(projection);
  const afterFullAB = store.list().find(c => c.from.id === viewA && c.to.id === viewB);
  assert.equal(afterFullAB.label, '라벨 M', 'restoreBoardConnectors must not overwrite existing live connector label');
  assert.equal(afterFullAB.state, 'done', 'restoreBoardConnectors must not overwrite existing live connector state');

  // Also: if user deleted A->B and then reopened missing C via scoped restore, A->B must NOT resurrect
  store.remove(afterFullAB.id);
  store.removeConnectorsForTarget('card', viewC);
  api.restoreBoardConnectors(projection, { onlyForViewIds: new Set([viewC]) });
  assert.equal(store.list().find(c => c.from.id === viewA && c.to.id === viewB), undefined, 'reopening C must not resurrect deleted A->B');
  assert.ok(store.list().find(c => c.from.id === viewA && c.to.id === viewC), 'reopening C restores A->C');

  // Verify openBoardProjection in eg-desk-surface.uc.js passes onlyForViewIds for missing-member reopen
  const missingBranch = SURFACE_SRC.slice(
    SURFACE_SRC.indexOf('if (missing.length > 0) {'),
    SURFACE_SRC.indexOf('if (missing.length > 0) {') + 450,
  );
  assert.match(missingBranch, /onlyForViewIds/, 'missing-member reopen must pass onlyForViewIds to restoreBoardConnectors');
});

test('snapshotBoardProjection reverse-maps live annotations targetCardId back to sourceId', () => {
  const snapshot = {
    version: 1,
    agenda: { id: 'board-ann', title: '주석 보드', memberCardIds: ['egd-card-7'], contextBindings: [] },
    cards: [{ id: 'egd-card-7', type: 'browser', runtimeState: { uri: 'https://example.com/' }, annotations: [{ id: 'set-1', targetCardId: 'egd-card-7', items: [] }] }],
    shapes: [],
  };
  const projection = SurfaceState.planBoardProjection(snapshot, 'proj-ann');
  const liveId = projection.idMap['egd-card-7'];
  assert.notEqual(liveId, 'egd-card-7');

  const liveRecord = {
    id: liveId,
    type: 'browser',
    runtimeState: { uri: 'https://example.com/' },
    annotations: [{ id: 'set-1', targetCardId: liveId, items: [] }],
  };
  const saved = SurfaceState.snapshotBoardProjection(projection, { [liveId]: liveRecord }, 2000);
  assert.equal(saved.cards[0].id, 'egd-card-7');
  assert.equal(saved.cards[0].annotations[0].targetCardId, 'egd-card-7', 'annotations targetCardId must be reverse-mapped to sourceId');
});
