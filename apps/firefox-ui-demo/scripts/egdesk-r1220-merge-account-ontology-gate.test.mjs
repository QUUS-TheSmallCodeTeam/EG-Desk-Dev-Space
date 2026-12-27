import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const ONTOLOGY_MJS = path.join(__dirname, '..', 'overlay', 'resources', 'surface', 'EGDeskSurfaceOntology.mjs');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');
const ontologySrc = fs.readFileSync(ONTOLOGY_MJS, 'utf8');

test('unifiedDebugLiveOntologyBinding preserves card-less binding with renderWorldDebug and drops bare null-card binding', () => {
  const start = surfaceSrc.indexOf('  function unifiedDebugLiveOntologyBinding() {');
  const end = surfaceSrc.indexOf('  let unifiedDebugBridgeMeta = null;', start);
  assert.ok(start >= 0 && end > start);
  const fnSrc = surfaceSrc.slice(start, end);
  const getLive = new Function(`${fnSrc}\nreturn (b) => { unifiedDebugOntologyBinding = b; return unifiedDebugLiveOntologyBinding(); };`)();

  const cardlessWithRenderer = { card: null, graph: { mapV2: true }, renderWorldDebug: () => true };
  assert.equal(getLive(cardlessWithRenderer), cardlessWithRenderer, 'card-less binding with explicit renderWorldDebug must stay live');

  assert.equal(getLive({ card: null, graph: { mapV2: true } }), null, 'bare null-card binding without renderer must still be cleared');

  assert.equal(getLive({ card: { _ontologyDisposed: true, isConnected: true }, graph: { mapV2: true }, renderWorldDebug: () => true }), null, 'disposed card binding must be cleared');
});

test('ontology cleanup sets _ontologyDisposed without nulling _ontologyGraph, and unifiedDebugCollectSnapshot ignores disposed DOM card', () => {
  const cleanIdx = ontologySrc.lastIndexOf('deskWindow.registerCleanup(() => {');
  assert.ok(cleanIdx >= 0);
  const cleanSlice = ontologySrc.slice(cleanIdx, cleanIdx + 240);
  assert.match(cleanSlice, /card\._ontologyDisposed = true;/);
  assert.doesNotMatch(cleanSlice, /card\._ontologyGraph = null;/, 'cleanup must not null _ontologyGraph (keeps null !== G0 distinct in resource timeline dispose checks)');

  const helperIdx = surfaceSrc.indexOf('  function unifiedDebugFindOpenOntologyCard() {');
  assert.ok(helperIdx >= 0);
  const helperEnd = surfaceSrc.indexOf('\n  }', helperIdx) + 4;
  const helperSrc = surfaceSrc.slice(helperIdx, helperEnd);
  const snapFn = surfaceSrc.indexOf('  function unifiedDebugCollectSnapshot(');
  assert.ok(snapFn >= 0);
  const snapStart = surfaceSrc.indexOf('    const openOntologyCard = ', snapFn);
  const snapEnd = surfaceSrc.indexOf('    const attached = [];', snapStart);
  assert.ok(snapStart >= 0 && snapEnd > snapStart);
  const snapSlice = surfaceSrc.slice(snapStart, snapEnd);
  const evalGraph = new Function('document', 'unifiedDebugLiveOntologyBinding', `${helperSrc}\n${snapSlice}\nreturn ontologyGraph;`);

  const disposedCard = { _ontologyDisposed: true, _ontologyGraph: { nodes: [{ id: 'stale-secret' }] } };
  assert.equal(
    evalGraph({ querySelector: () => disposedCard }, () => null),
    null,
    'disposed ontology card still in DOM must not leak its graph into unifiedDebugCollectSnapshot',
  );
});
