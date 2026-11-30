import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { compareGraphs, documentHash, timeAssignment } from './egdesk-ontology-compare.mjs';
import { exportGraphToSeed, loadGraph, writeSeedExport } from './egdesk-ontology-seed-export.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_PATH = path.join(HERE, '../overlay/resources/ontology/graph.json');
const seed = () => JSON.parse(readFileSync(SEED_PATH, 'utf8'));
const FUTURE = 'company-server@future', PRESENT = 'company-server@present';
const clone = value => JSON.parse(JSON.stringify(value));

function tmp(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-l105-test-')));
  t.after(() => { assert.match(path.basename(dir), /^egdesk-l105-test-/); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
function storeWithSeed(t) {
  const dir = tmp(t);
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(seed());
  t.after(() => store.close());
  return { dir, dbPath, store };
}
const prov = id => ({ confirmationId: id });
// Write md + reread exactly like the real flow (export -> files on disk -> load folder).
async function roundTrip(t, graph) {
  const exported = exportGraphToSeed(graph);
  const { out } = await writeSeedExport(exported, path.join(tmp(t), 'seed'));
  return { exported, out, reread: await loadGraph(out) };
}
// Move a snapshot's time assignment everywhere the graph keeps it.
function setAssignment(graph, snapshotId, timeSlice, status) {
  const snap = graph.snapshots.find(s => s.snapshotId === snapshotId);
  Object.assign(snap, { timeSlice, status });
  Object.assign(graph.nodes.find(n => n.id === snap.id), { timeSlice, snapshotStatus: status });
  for (const o of graph.occurrences) if (o.snapshotId === snapshotId) Object.assign(o, { timeSlice, status });
}

test('seed -> export -> re-read: structure and semantics both pass; graph.json is generated from the exported md', async t => {
  const graph = seed();
  const { exported, out, reread } = await roundTrip(t, graph);
  const result = compareGraphs(graph, reread);
  assert.equal(result.structure.verdict, 'pass', JSON.stringify(result.structure.diffs));
  assert.equal(result.semantics.verdict, 'pass');
  assert.equal(result.semantics.units, 2);
  assert.equal(result.ok, true);
  assert.equal(exported.warnings.length, 0);
  assert.equal(exported.check.ok, true);
  assert.equal(JSON.parse(readFileSync(path.join(out, 'graph.json'), 'utf8')).nodeCount, graph.nodeCount);
  assert.ok(existsSync(path.join(out, 'ontology', 'snapshots', 'company-server.future.md')));
  assert.ok(existsSync(path.join(out, 'export-report.json')));
  // Same generator code => the exported seed re-reads to a graph identical to what graph.json holds.
  assert.deepEqual(JSON.parse(JSON.stringify(reread)), JSON.parse(readFileSync(path.join(out, 'graph.json'), 'utf8')));
  const second = await roundTrip(t, JSON.parse(readFileSync(path.join(out, 'graph.json'), 'utf8')));
  assert.equal(second.exported.graphJson, exported.graphJson, 'export is idempotent');
});

test('the exported graph.json imports into a fresh store and reads back equal', async t => {
  const { out } = await roundTrip(t, seed());
  const store = openOntologyStore({ dbPath: path.join(tmp(t), 'again.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(readFileSync(path.join(out, 'graph.json'), 'utf8')));
  const result = compareGraphs(seed(), store.readGraph());
  assert.equal(result.summary.startsWith('구조 통과, 의미 통과'), true);
});

test('writes only under --out: repo ontology/, non-empty and nested-over-repo targets are refused', async t => {
  const exported = exportGraphToSeed(seed());
  const repoRoot = path.resolve(HERE, '../../..');
  for (const target of [path.join(repoRoot, 'ontology'), path.join(repoRoot, 'ontology', 'x'), repoRoot]) {
    await assert.rejects(() => writeSeedExport(exported, target), error => error.code === 'EXPORT_REFUSED_REPO_ONTOLOGY');
  }
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'keep.txt'), 'x');
  await assert.rejects(() => writeSeedExport(exported, dir), error => error.code === 'EXPORT_OUT_NOT_EMPTY');
  assert.equal(readdirSync(dir).join(), 'keep.txt');
});

test('store after MemBrain complete / cancel / structure change round-trips with both verdicts passing', async t => {
  for (const scenario of ['complete', 'cancel', 'change']) {
    const { store } = storeWithSeed(t);
    const before = store.readGraph();
    if (scenario === 'complete') store.applySnapshotTransition({ kind: 'complete', snapshotId: FUTURE, body: '# 제목\n\n서버는 이제 서버 랙에 있다.', provenance: prov('c1') });
    if (scenario === 'cancel') store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: prov('c2') });
    if (scenario === 'change') {
      const occurrence = before.occurrences.find(o => o.snapshotId === FUTURE && o.refId.endsWith('.windows'));
      const from = before.nodes.find(n => n.id === occurrence.conceptId);
      const to = before.nodes.find(n => n.id !== from.id && n.layer === from.layer && n.type === from.type && n.snapshotId == null && !n.synthetic);
      assert.ok(to, 'a same layer/type concept exists');
      store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# 미래\n\n운영체제를 바꾼다.', structure: { refId: occurrence.refId, toConceptId: to.id }, provenance: prov('c3') });
      store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: '# 미래\n\n새 개념으로 바꾼다.', structure: { refId: occurrence.refId, newConcept: { label: '새 운영체제', body: '새로 이름 붙인 개념' } }, provenance: prov('c4') });
    }
    const current = store.readGraph();
    const { reread } = await roundTrip(t, current);
    const result = compareGraphs(current, reread);
    assert.equal(result.structure.verdict, 'pass', `${scenario}: ${JSON.stringify(result.structure.diffs)}`);
    assert.equal(result.semantics.verdict, 'pass', `${scenario}: ${JSON.stringify(result.semantics.diffs)}`);
    const slots = Object.fromEntries(current.snapshots.map(s => [s.snapshotId, timeAssignment(s.timeSlice, s.status)]));
    if (scenario === 'complete') assert.deepEqual(slots, { [FUTURE]: '현재', [PRESENT]: '과거' });
    if (scenario === 'cancel') assert.deepEqual(slots, { [FUTURE]: '취소', [PRESENT]: '현재' });
    // And the seed itself differs in meaning from the changed store: complete/cancel move time assignment.
    const against = compareGraphs(before, current);
    if (scenario !== 'change') {
      assert.equal(against.semantics.verdict, 'fail', scenario);
      assert.match(against.summary, /의미 불통과/);
      assert.ok(against.semantics.diffs.some(d => d.kind === 'timeAssignment.count'), JSON.stringify(against.semantics.diffs));
    } else {
      assert.equal(against.semantics.verdict, 'fail');
      assert.ok(against.semantics.diffs.some(d => d.kind === 'occurrence.concept'), JSON.stringify(against.semantics.diffs));
      assert.equal(against.semantics.bodyChanged.length, 0, 'diffs found, so no pairing reached body');
    }
  }
});

test('semantic-only difference (time assignment swapped) is caught as not passing', () => {
  const a = seed(), b = seed();
  setAssignment(b, FUTURE, 'present', 'observed');
  setAssignment(b, PRESENT, 'future', 'planned');
  const result = compareGraphs(a, b);
  assert.equal(result.semantics.verdict, 'fail');
  assert.equal(result.ok, false);
  assert.match(result.summary, /의미 불통과/);
  // Same ids, same sets: only the time assignment moved. The semantic diff names it.
  assert.ok(result.semantics.diffs.some(d => d.kind === 'occurrence.concept' || d.kind === 'continuesFrom.chain'), JSON.stringify(result.semantics.diffs));
  const cancelled = seed();
  setAssignment(cancelled, FUTURE, 'past', 'cancelled');
  assert.equal(compareGraphs(a, cancelled).semantics.verdict, 'fail');
  const chain = seed();
  chain.snapshots.find(s => s.snapshotId === FUTURE).continuesFrom = null;
  chain.nodes.find(n => n.id === 'snapshot.company_server.future').continuesFrom = null;
  const chainResult = compareGraphs(a, chain);
  assert.ok(chainResult.semantics.diffs.some(d => d.kind === 'continuesFrom.chain'), JSON.stringify(chainResult.semantics.diffs));
});

test('structure-only differences (id order, key order, whitespace, line endings) pass as the same meaning', () => {
  const a = seed(), b = clone(seed());
  b.nodes.reverse(); b.edges.reverse(); b.snapshots.reverse(); b.occurrences.reverse(); b.referenceEdges.reverse();
  for (const node of b.nodes) {
    node.aliases = [...(node.aliases || [])].reverse();
    node.occurrences = [...(node.occurrences || [])].reverse();
    if (node.body) node.body = `${node.body.replace(/\n/g, '\r\n')}  \r\n\r\n`;
  }
  const keyOrder = value => (Array.isArray(value) ? value.map(keyOrder) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).reverse().map(k => [k, keyOrder(value[k])])) : value);
  const result = compareGraphs(a, keyOrder(b));
  assert.equal(result.structure.verdict, 'pass', JSON.stringify(result.structure.diffs));
  assert.equal(result.semantics.verdict, 'pass');
  assert.equal(result.summary.startsWith('구조 통과, 의미 통과'), true);
  assert.equal(documentHash(a.nodes[0]), documentHash(a.nodes[0]));
});

test('structure passes but nothing to judge, or structure-only requested: reported as "의미 미확인", never as pass', () => {
  const empty = seed();
  empty.snapshots = []; empty.occurrences = []; empty.referenceEdges = [];
  for (const node of empty.nodes) if (node.type === 'composite_snapshot') { node.type = 'concept'; node.subjectId = node.snapshotId = node.timeSlice = node.snapshotStatus = node.continuesFrom = node.rootRef = null; node.occurrences = []; node.referenceEdges = []; }
  const none = compareGraphs(empty, clone(empty));
  assert.equal(none.structure.verdict, 'pass');
  assert.equal(none.semantics.verdict, 'unverified');
  assert.equal(none.summary, '구조 통과, 의미 미확인');
  assert.equal(none.ok, false);
  const only = compareGraphs(seed(), seed(), { semantics: false });
  assert.equal(only.structure.verdict, 'pass');
  assert.equal(only.semantics.verdict, 'unverified');
  assert.equal(only.summary, '구조 통과, 의미 미확인');
  assert.match(only.semantics.outOfScope, /본문 요지/);
});

test('occurrence concept identity follows id/alias, not display name alone', () => {
  const a = seed(), b = seed();
  // B renames the concept id of the future CPU; with A's id as alias it is the same concept, without it it is not.
  const rename = (graph, withAlias) => {
    const concept = graph.nodes.find(n => n.id === 'cpu');
    concept.id = 'processor'; concept.aliases = withAlias ? ['cpu'] : [];
    for (const o of graph.occurrences) if (o.conceptId === 'cpu') o.conceptId = 'processor';
    for (const s of graph.snapshots) for (const o of s.occurrences) if (o.conceptId === 'cpu') o.conceptId = 'processor';
    for (const n of graph.nodes) for (const o of n.occurrences || []) if (o.conceptId === 'cpu') o.conceptId = 'processor';
  };
  const aliased = clone(b); rename(aliased, true);
  const ok = compareGraphs(a, aliased); // seed's own alias 'processor' also links them
  assert.equal(ok.semantics.verdict, 'pass', JSON.stringify(ok.semantics.diffs));
  assert.equal(ok.structure.verdict, 'fail', 'ids differ, so structure says so');
  const plain = clone(b); rename(plain, false);
  plain.nodes.find(n => n.id === 'processor').label = 'cpu';
  const noAlias = clone(a); noAlias.nodes.find(n => n.id === 'cpu').aliases = [];
  const bad = compareGraphs(noAlias, plain);
  assert.equal(bad.semantics.verdict, 'fail', 'same label is not identity');
  assert.ok(bad.semantics.diffs.some(d => d.kind === 'occurrence.concept'));
});

test('independently built graphs: subject map lines up different subject ids; body-only changes are flagged, not judged', () => {
  const a = seed(), b = clone(seed());
  for (const s of b.snapshots) s.subjectId = 'office-server';
  for (const n of b.nodes) if (n.subjectId) n.subjectId = 'office-server';
  for (const o of b.occurrences) o.subjectId = 'office-server';
  assert.equal(compareGraphs(a, b).semantics.verdict, 'fail');
  const mapped = compareGraphs(a, b, { subjectMap: { 'company-server': 'office-server' } });
  assert.equal(mapped.semantics.verdict, 'pass', JSON.stringify(mapped.semantics.diffs));
  const reworded = clone(a);
  reworded.nodes.find(n => n.id === 'snapshot.company_server.future').body += '\n\n문장을 더했다.';
  const wording = compareGraphs(a, reworded);
  assert.equal(wording.semantics.verdict, 'pass');
  assert.equal(wording.structure.verdict, 'fail');
  assert.equal(wording.semantics.bodyChanged.length, 1);
});

test('CLI: export then compare exit codes and output (sqlite copy in, md out)', async t => {
  const { dir, store, dbPath } = storeWithSeed(t);
  store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: prov('cli') });
  store.close();
  const out = path.join(dir, 'seed-out');
  const node = process.execPath;
  const exportRun = spawnSync(node, [path.join(HERE, 'egdesk-ontology-seed-export.mjs'), '--db', dbPath, '--out', out], { encoding: 'utf8' });
  assert.equal(exportRun.status, 0, exportRun.stderr + exportRun.stdout);
  assert.equal(JSON.parse(exportRun.stdout).selfCheck.semantics, 'pass');
  const same = spawnSync(node, [path.join(HERE, 'egdesk-ontology-compare-cli.mjs'), dbPath, path.join(out, 'ontology')], { encoding: 'utf8' });
  assert.equal(same.status, 0, same.stdout + same.stderr);
  assert.match(same.stdout, /구조 통과, 의미 통과/);
  const differ = spawnSync(node, [path.join(HERE, 'egdesk-ontology-compare-cli.mjs'), SEED_PATH, path.join(out, 'ontology')], { encoding: 'utf8' });
  assert.equal(differ.status, 1);
  assert.match(differ.stdout, /의미 불통과/);
  const structureOnly = spawnSync(node, [path.join(HERE, 'egdesk-ontology-compare-cli.mjs'), SEED_PATH, SEED_PATH, '--structure-only'], { encoding: 'utf8' });
  assert.equal(structureOnly.status, 3);
  assert.match(structureOnly.stdout, /구조 통과, 의미 미확인/);
  const missing = spawnSync(node, [path.join(HERE, 'egdesk-ontology-seed-export.mjs'), '--db', path.join(dir, 'nope.sqlite'), '--out', path.join(dir, 'x')], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.equal(existsSync(path.join(dir, 'nope.sqlite')), false, 'the CLI never creates a database');
});
