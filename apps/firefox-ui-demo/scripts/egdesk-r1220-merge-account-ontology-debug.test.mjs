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

test('F12: card._renderUnifiedOntologyDebug returns false after cleanup (disposed === true)', () => {
  const line = ontologySrc.match(/card\._renderUnifiedOntologyDebug = [^\n]+/)?.[0];
  assert.ok(line, '_renderUnifiedOntologyDebug assignment must exist');
  let rendered = 0;
  const card = { _ontologyGraph: { nodes: [] } };
  const fn = new Function('card', 'localState', 'disposed', 'renderOntologyMapV2', `${line}\nreturn card._renderUnifiedOntologyDebug;`);
  const renderDebug = fn(card, {}, true, () => { rendered += 1; return true; });
  assert.equal(renderDebug({}, { nodes: [] }), false, 'disposed ontology card must not render debug graph');
  assert.equal(rendered, 0);
});

test('F14: unifiedDebugLiveOntologyBinding rejects null-card binding and unifiedDebugSyncTriggerState uses it', () => {
  const start = surfaceSrc.indexOf('  function unifiedDebugLiveOntologyBinding() {');
  const end = surfaceSrc.indexOf('  let unifiedDebugBridgeMeta = null;', start);
  assert.ok(start >= 0 && end > start);
  const fnSrc = surfaceSrc.slice(start, end);
  const getLive = new Function(`${fnSrc}\nreturn (b) => { unifiedDebugOntologyBinding = b; return unifiedDebugLiveOntologyBinding(); };`)();

  assert.equal(getLive({ card: null, graph: { id: 'g0' } }), null, 'binding with null card must be cleared');

  const syncStart = surfaceSrc.indexOf('  function unifiedDebugSyncTriggerState() {');
  const syncEnd = surfaceSrc.indexOf('  function unifiedDebugSyncRecoveryAria(', syncStart);
  assert.ok(syncStart >= 0 && syncEnd > syncStart);
  const syncSrc = surfaceSrc.slice(syncStart, syncEnd);
  assert.match(syncSrc, /unifiedDebugLiveOntologyBinding\(\)\?\.card/, 'unifiedDebugSyncTriggerState must consult unifiedDebugLiveOntologyBinding()');
});
