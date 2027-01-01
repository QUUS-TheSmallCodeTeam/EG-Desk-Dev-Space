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

// The assignment spans several lines. It ends at the closing brace that stands
// at its own indentation, so nothing after it is taken along.
function debugRenderer({ card, localState = {}, disposed = false }) {
  const block = ontologySrc.match(/^( *)card\._renderUnifiedOntologyDebug = [\s\S]*?\n\1\};$/m)?.[0];
  assert.ok(block, '_renderUnifiedOntologyDebug assignment must exist');
  const calls = [];
  const render = new Function('card', 'localState', 'disposed', 'renderOntologyMapV2', `${block}\nreturn card._renderUnifiedOntologyDebug;`)(
    card, localState, disposed, (...args) => { calls.push(args); return true; });
  return { render, calls };
}

test('F12: card._renderUnifiedOntologyDebug returns false after cleanup (disposed === true)', () => {
  const card = { _ontologyGraph: { nodes: [] } };
  const { render, calls } = debugRenderer({ card, disposed: true });
  const host = {};
  // The card's own graph, so only the cleanup can be the reason to refuse.
  assert.equal(render(host, card._ontologyGraph), false, 'disposed ontology card must not render debug graph');
  assert.equal(render(host), false);
  assert.deepEqual([calls.length, host], [0, {}]);
});

test('F12: the debug drawer draws only the graph the card holds now', () => {
  const card = { _ontologyGraph: { nodes: [] } };
  const { render, calls } = debugRenderer({ card });
  const host = {}, earlier = card._ontologyGraph;
  assert.equal(render(host, { nodes: [] }), false, 'an equal copy is still another graph');
  card._ontologyGraph = { nodes: [] };
  assert.equal(render(host, earlier), false, 'a graph the card has replaced');
  card._ontologyGraph = null;
  assert.equal(render(host, earlier), false, 'a graph whose binding was revoked');
  assert.equal(render(host), false);
  assert.deepEqual([calls.length, host], [0, {}]);
});

test('F12: a live card draws its own graph beside itself and keeps its own reader', () => {
  const card = { _ontologyGraph: { nodes: [] } };
  const release = () => assert.fail('the reader of the card must stay');
  const localState = { logBusy: null, _mapV2: { viewMode: 'list', debugMode: false, _releaseReader: release,
    _stopVisualGraphDrag: release, _stopVisualGraphCardEsc: release } };
  const { render, calls } = debugRenderer({ card, localState });
  const host = {};
  assert.equal(render(null, card._ontologyGraph), false, 'nothing to draw into');
  assert.equal(render(host, card._ontologyGraph), true);
  assert.equal(render(host), true, 'the graph of the card is the default');
  assert.equal(calls.length, 2);
  for (const [into, graph, state] of calls) {
    assert.equal(into, host);
    assert.equal(graph, card._ontologyGraph);
    assert.deepEqual(state, { logBusy: null, _mapV2: { viewMode: 'list', debugMode: true, _releaseReader: null } });
  }
  assert.deepEqual([localState._mapV2._releaseReader, localState._mapV2.debugMode], [release, false]);
  assert.equal(localState._mapV2._stopVisualGraphDrag, release);
  assert.equal(localState._mapV2._stopVisualGraphCardEsc, release);
  assert.equal(host._unifiedDebugDrawerHost, true);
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
