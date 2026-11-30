// Round l (L122): md seed folder -> live ontology.sqlite (in-process; the child-process CLI checks are in egdesk-ontology-seed-import-cli.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { compareGraphs } from './egdesk-ontology-compare.mjs';
import { exportGraphToSeed, loadGraph, writeSeedExport } from './egdesk-ontology-seed-export.mjs';
import { runSeedImport, seedFolderHash } from './egdesk-ontology-seed-import.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_PATH = path.join(HERE, '../overlay/resources/ontology/graph.json');
const seed = () => JSON.parse(readFileSync(SEED_PATH, 'utf8'));
const FUTURE = 'company-server@future';

function tmp(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-l122-test-')));
  t.after(() => { assert.match(path.basename(dir), /^egdesk-l122-test-/); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}
// A live store (seed imported, then one logged change so it has history) and the md folder exported from it.
async function fixture(t, { history = true } = {}) {
  const dir = tmp(t);
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(seed());
  if (history) store.applySnapshotTransition({ kind: 'change', snapshotId: FUTURE, body: `${store.readGraph().nodes.find(n => n.id === 'snapshot.company_server.future').body}\n\n추가 메모 하나.`, provenance: { confirmationId: 'hist-1' } });
  const { out } = await writeSeedExport(exportGraphToSeed(store.readGraph()), path.join(dir, 'seed'));
  t.after(() => store.close());
  return { dir, dbPath, store, out, md: rel => path.join(out, 'ontology', rel) };
}
const edit = (file, fn) => writeFileSync(file, fn(readFileSync(file, 'utf8')));
// Everything the tables hold, row by row, minus the envelope (it carries the change log).
function dump(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const out = {};
    for (const table of ['ontology_concepts', 'ontology_edges', 'ontology_snapshots', 'ontology_occurrences', 'ontology_reference_edges']) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY position`).all();
    return JSON.stringify(out);
  } finally { db.close(); }
}
const withoutLog = graph => { const copy = JSON.parse(JSON.stringify(graph)); delete copy.membrainLog; return JSON.stringify(copy); };

test('an unedited export previews as no difference (exit 0, nothing written)', async t => {
  const fx = await fixture(t);
  const before = dump(fx.dbPath);
  const run = await runSeedImport({ db: fx.dbPath, from: fx.out });
  assert.equal(run.exitCode, 0, run.lines.join('\n'));
  assert.deepEqual(run.result.counts, { changed: 0, added: 0, removed: 0 });
  const applied = await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true });
  assert.equal(applied.exitCode, 0);
  assert.equal(applied.result.applied, false);
  assert.equal(dump(fx.dbPath), before);
  assert.equal(fx.store.changeLog().length, 1);
});

test('a body, name and summary edit: preview writes nothing; apply records one seed_import; revert restores the rows byte for byte', async t => {
  const fx = await fixture(t);
  const before = dump(fx.dbPath), graphBefore = withoutLog(fx.store.readGraph());
  edit(fx.md('concepts/cpu.md'), text => text.replace(/^summary: .*$/m, 'summary: 고친 요약').replace(/\n# [^\n]*\n/, '\n# 처리 장치\n') + '\n새로 쓴 문단.\n');
  const preview = await runSeedImport({ db: fx.dbPath, from: fx.out });
  assert.equal(preview.exitCode, 1, preview.lines.join('\n'));
  assert.deepEqual(preview.result.view.nodes.changed.map(item => item.key), ['cpu']);
  assert.ok(preview.result.view.nodes.changed[0].fields.includes('body') && preview.result.view.nodes.changed[0].fields.includes('summary'));
  assert.equal(dump(fx.dbPath), before, 'a preview never writes');
  const run = await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true });
  assert.equal(run.exitCode, 0, run.lines.join('\n'));
  assert.equal(run.result.applied, true);
  const cpu = fx.store.readGraph().nodes.find(n => n.id === 'cpu');
  assert.equal(cpu.summary, '고친 요약');
  assert.match(cpu.body, /새로 쓴 문단/);
  const entry = fx.store.changeLog().at(-1);
  assert.equal(entry.kind, 'seed_import');
  assert.equal(entry.provenance.seedHash, (await seedFolderHash(fx.out)).hash);
  assert.equal(entry.provenance.source, 'seed_import');
  assert.equal((await runSeedImport({ db: fx.dbPath, from: fx.out })).exitCode, 0, 'applied: nothing left to import');
  assert.equal(fx.store.revertChange(entry.changeId).reverted, true);
  assert.equal(dump(fx.dbPath), before);
  assert.equal(withoutLog(fx.store.readGraph()), graphBefore);
  assert.equal(fx.store.integrity().ok, true);
});

test('adding a node with a relation, dropping the relation, then removing the node; each step reverts to the exact rows before it', async t => {
  const fx = await fixture(t);
  const initial = dump(fx.dbPath);
  const gpu = relations => `---\nid: gpu\ntype: hardware_resource\nlayer: architecture\nsummary: 그래픽 처리 장치\n${relations}---\n\n# GPU\n\n새 부품.\n`;
  const apply = async () => { const run = await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true }); assert.equal(run.exitCode, 0, run.lines.join('\n')); assert.equal(fx.store.integrity().ok, true); return fx.store.changeLog().at(-1).changeId; };
  writeFileSync(fx.md('concepts/gpu.md'), gpu('relations:\n  part_of:\n    - computer\n'));
  const preview = await runSeedImport({ db: fx.dbPath, from: fx.out });
  assert.equal(preview.exitCode, 1, preview.lines.join('\n'));
  assert.deepEqual(preview.result.view.nodes.added, ['gpu']);
  assert.ok(preview.result.view.edges.added.length >= 1);
  assert.equal(preview.result.view.dangers.length, 0);
  const addId = await apply();
  const afterAdd = dump(fx.dbPath);
  let graph = fx.store.readGraph();
  assert.ok(graph.edges.some(e => e.source === 'gpu' && e.target === 'computer'));
  assert.equal(graph.nodeCount, graph.nodes.length);
  assert.equal(graph.edgeCount, graph.edges.length);
  writeFileSync(fx.md('concepts/gpu.md'), gpu(''));
  const dropId = await apply();
  const afterDrop = dump(fx.dbPath);
  assert.ok(!fx.store.readGraph().edges.some(e => e.source === 'gpu'));
  assert.ok(fx.store.readGraph().nodes.some(n => n.id === 'gpu'));
  unlinkSync(fx.md('concepts/gpu.md'));
  const removeId = await apply();
  assert.ok(!fx.store.readGraph().nodes.some(n => n.id === 'gpu'));
  fx.store.revertChange(removeId);
  assert.equal(dump(fx.dbPath), afterDrop);
  fx.store.revertChange(dropId);
  assert.equal(dump(fx.dbPath), afterAdd);
  fx.store.revertChange(addId);
  assert.equal(dump(fx.dbPath), initial, 'rows come back at their old positions');
});

test('a time assignment change in the md is applied and reverted; the compare tool agrees with the result', async t => {
  const fx = await fixture(t);
  const before = dump(fx.dbPath);
  edit(fx.md('snapshots/company-server.future.md'), text => text.replace(/^time_slice: future$/m, 'time_slice: past').replace(/^status: planned$/m, 'status: cancelled'));
  const preview = await runSeedImport({ db: fx.dbPath, from: fx.out });
  assert.equal(preview.exitCode, 1, preview.lines.join('\n'));
  assert.deepEqual(preview.result.view.timeAssignmentChanges, [{ snapshotId: FUTURE, from: '계획', to: '취소' }]);
  assert.equal((await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true })).exitCode, 0);
  const snap = fx.store.readGraph().snapshots.find(s => s.snapshotId === FUTURE);
  assert.equal(snap.timeSlice, 'past');
  assert.equal(snap.status, 'cancelled');
  assert.ok(fx.store.readGraph().occurrences.filter(o => o.snapshotId === FUTURE).every(o => o.timeSlice === 'past' && o.status === 'cancelled'));
  const compared = compareGraphs(fx.store.readGraph(), await loadGraph(fx.out));
  assert.equal(compared.structure.verdict, 'pass', JSON.stringify(compared.structure.diffs));
  assert.equal(compared.semantics.verdict, 'pass');
  fx.store.revertChange(fx.store.changeLog().at(-1).changeId);
  assert.equal(dump(fx.dbPath), before);
});

test('the database changing after the preview is refused (exit 3) and nothing is written', async t => {
  const fx = await fixture(t);
  edit(fx.md('concepts/cpu.md'), text => `${text}\n두 번째 줄.\n`);
  const previewed = (await runSeedImport({ db: fx.dbPath, from: fx.out })).result.graphHash;
  fx.store.applySnapshotTransition({ kind: 'cancel', snapshotId: FUTURE, provenance: { confirmationId: 'racer' } });
  const before = dump(fx.dbPath), logLength = fx.store.changeLog().length;
  const run = await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true, expectHash: previewed });
  assert.equal(run.exitCode, 3, run.lines.join('\n'));
  assert.equal(run.result.refused, 'changed');
  assert.equal(dump(fx.dbPath), before);
  assert.equal(fx.store.changeLog().length, logLength);
  assert.throws(() => fx.store.applySeedImport({ seedGraph: {}, provenance: { seedHash: 'x' }, expectedGraphHash: previewed }), e => e.code === 'INVALID_ONTOLOGY_CHANGE');
  assert.throws(() => fx.store.applySeedImport({ seedGraph: { nodes: [] }, provenance: { seedHash: 'x' } }), e => e.code === 'INVALID_ONTOLOGY_CHANGE');
});

test('removing what a logged MemBrain change created is refused unless --allow-remove, and then it is revertible', async t => {
  const fx = await fixture(t, { history: false });
  fx.store.applySnapshotCreate({ mode: 'present', subject: { newConcept: { label: '새 서버', body: '# 새 서버\n\n본문' } }, components: [], body: '# 새 서버 · 현재\n\n본문', provenance: { confirmationId: 'mb-1' } });
  const before = dump(fx.dbPath);
  // the md folder was exported BEFORE MemBrain made it, so it lacks those rows
  const stale = path.join(fx.dir, 'stale');
  const { out } = await writeSeedExport(exportGraphToSeed(seed()), stale);
  const preview = await runSeedImport({ db: fx.dbPath, from: out });
  assert.equal(preview.exitCode, 1);
  assert.ok(preview.result.view.dangers.length > 0);
  assert.ok(preview.result.view.nodes.removed.length > 0);
  const refused = await runSeedImport({ db: fx.dbPath, from: out, apply: true });
  assert.equal(refused.exitCode, 3, refused.lines.join('\n'));
  assert.equal(refused.result.refused, 'danger');
  assert.equal(dump(fx.dbPath), before);
  const allowed = await runSeedImport({ db: fx.dbPath, from: out, apply: true, allowRemove: true });
  assert.equal(allowed.exitCode, 0, allowed.lines.join('\n'));
  assert.deepEqual(fx.store.readGraph().snapshots.map(s => s.snapshotId), seed().snapshots.map(s => s.snapshotId));
  assert.equal(fx.store.integrity().ok, true);
  fx.store.revertChange(fx.store.changeLog().at(-1).changeId);
  assert.equal(dump(fx.dbPath), before);
});

test('deleting the md of a planned snapshot (rows in the middle of every table) is applied and reverted in place', async t => {
  const fx = await fixture(t, { history: false });
  const before = dump(fx.dbPath);
  unlinkSync(fx.md('snapshots/company-server.future.md'));
  const run = await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true });
  assert.equal(run.exitCode, 0, run.lines.join('\n'));
  assert.ok(!fx.store.readGraph().snapshots.some(s => s.snapshotId === FUTURE));
  assert.ok(run.result.view.snapshots.removed.includes(FUTURE));
  assert.equal(fx.store.integrity().ok, true);
  fx.store.revertChange(fx.store.changeLog().at(-1).changeId);
  assert.equal(dump(fx.dbPath), before);
});

test('DB-only records (a place node, an Agent note) are left alone', async t => {
  const fx = await fixture(t, { history: false });
  fx.store.applyAgentNote({ agentProfileId: 'agent-1', snapshotId: FUTURE, kind: 'change', label: '메모', body: '에이전트 메모', provenance: { confirmationId: 'n1' } });
  fx.store.applyPlaceObservations({ boardId: 'b1', boardTitle: 'Board 1', topics: [{ conceptId: 'cpu' }], turnId: 't1' });
  const before = dump(fx.dbPath);
  const { out } = await writeSeedExport(exportGraphToSeed(seed()), path.join(fx.dir, 'plain'));
  const run = await runSeedImport({ db: fx.dbPath, from: out });
  assert.equal(run.exitCode, 0, run.lines.join('\n'));
  assert.equal(dump(fx.dbPath), before);
});

test('a missing database or folder is an input error and no database is created', async t => {
  const fx = await fixture(t);
  const missing = path.join(fx.dir, 'nope.sqlite');
  assert.equal((await runSeedImport({ db: missing, from: fx.out })).exitCode, 2);
  assert.equal(existsSync(missing), false);
  assert.equal((await runSeedImport({ db: fx.dbPath, from: path.join(fx.dir, 'no-folder') })).exitCode, 2);
  assert.equal((await runSeedImport({ db: fx.dbPath })).exitCode, 2);
  const empty = path.join(fx.dir, 'empty.sqlite');
  writeFileSync(empty, '');
  assert.equal((await runSeedImport({ db: empty, from: fx.out })).exitCode, 2);
});

test('round trip: export -> edit -> import -> compare passes, and a second export matches the md again', async t => {
  const fx = await fixture(t);
  edit(fx.md('concepts/ram.md'), text => `${text}\n사람이 덧붙인 문장.\n`);
  edit(fx.md('snapshots/company-server.present.md'), text => text.replace(/^summary: .*$/m, 'summary: 고친 현재 요약'));
  assert.equal((await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true })).exitCode, 0);
  const compared = compareGraphs(fx.store.readGraph(), await loadGraph(fx.out));
  assert.equal(compared.ok, true, JSON.stringify([compared.structure.diffs, compared.semantics.diffs]));
  const again = await writeSeedExport(exportGraphToSeed(fx.store.readGraph()), path.join(fx.dir, 'again'));
  assert.equal((await seedFolderHash(again.out)).hash, (await seedFolderHash(fx.out)).hash);
  assert.equal((await runSeedImport({ db: fx.dbPath, from: fx.out })).exitCode, 0);
});

test('user_version and application_id are unchanged by an import', async t => {
  const fx = await fixture(t);
  edit(fx.md('concepts/cpu.md'), text => `${text}\n끝.\n`);
  await runSeedImport({ db: fx.dbPath, from: fx.out, apply: true });
  const db = new DatabaseSync(fx.dbPath, { readOnly: true });
  try { assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1); } finally { db.close(); }
});
