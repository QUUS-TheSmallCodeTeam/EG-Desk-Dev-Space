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

test('R3a: unifiedDebugCollectSnapshot skips leading disposed ontology card and finds subsequent live card', () => {
  const helperIdx = surfaceSrc.indexOf('  function unifiedDebugFindOpenOntologyCard() {');
  assert.ok(helperIdx >= 0, 'unifiedDebugFindOpenOntologyCard helper must exist');
  const helperEnd = surfaceSrc.indexOf('\n  }', helperIdx) + 4;
  const helperSrc = surfaceSrc.slice(helperIdx, helperEnd);

  const snapFn = surfaceSrc.indexOf('  function unifiedDebugCollectSnapshot(');
  const snapStart = surfaceSrc.indexOf('    const openOntologyCard = ', snapFn);
  const snapEnd = surfaceSrc.indexOf('    const attached = [];', snapStart);
  assert.ok(snapFn >= 0 && snapStart >= 0 && snapEnd > snapStart);
  const snapSlice = surfaceSrc.slice(snapStart, snapEnd);

  const disposedCard = { id: 'card-1', _ontologyDisposed: true, _ontologyGraph: { id: 'G0-stale' } };
  const liveCard = { id: 'card-2', _ontologyDisposed: false, _ontologyGraph: { id: 'G1-live' } };
  const fakeDoc = {
    querySelector: () => disposedCard,
    querySelectorAll: (sel) => (sel === '.egd-ontology-card' ? [disposedCard, liveCard] : []),
  };
  const evalFn = new Function('document', 'unifiedDebugLiveOntologyBinding', `${helperSrc}\n${snapSlice}\nreturn { openOntologyCard, ontologyGraph };`);
  const res = evalFn(fakeDoc, () => null);
  assert.equal(res.openOntologyCard?.id, 'card-2');
  assert.equal(res.ontologyGraph?.id, 'G1-live');
});

test('R3b: ontology debug menu renderWorldDebug closure checks _ontologyDisposed and reads live humanCard._ontologyGraph instead of stale graph', () => {
  const idx = ontologySrc.indexOf("recordLinks.openUnifiedDebugDrawer({ tab: 'ontology', opener: ev?.currentTarget || debugToggleBtn, card: humanCard, graph, renderWorldDebug:");
  assert.ok(idx >= 0, 'debug menu openUnifiedDebugDrawer call must exist');
  const line = ontologySrc.slice(idx, ontologySrc.indexOf('\n', idx));
  assert.match(line, /humanCard\?\._ontologyDisposed === true \|\| !host/);
  assert.match(line, /nextGraph \|\| humanCard\?\._ontologyGraph \|\| null/);
  assert.doesNotMatch(line, /nextGraph \|\| graph\b/);
});

test('CE-2: closeUnifiedDebugDrawer syncs ontology trigger ARIA before clearing unifiedDebugOntologyBinding', () => {
  const start = surfaceSrc.indexOf('  function closeUnifiedDebugDrawer(');
  const end = surfaceSrc.indexOf('  function toggleUnifiedDebugDrawer(', start);
  assert.ok(start >= 0 && end > start);
  const body = surfaceSrc.slice(start, end);
  const syncIdx = body.indexOf('unifiedDebugSyncTriggerState();');
  const clearIdx = body.indexOf('unifiedDebugOntologyBinding = null;');
  assert.ok(syncIdx >= 0 && clearIdx >= 0);
  assert.ok(syncIdx < clearIdx, 'unifiedDebugSyncTriggerState must run before unifiedDebugOntologyBinding = null so live card debug button resets aria-expanded to false');
});
