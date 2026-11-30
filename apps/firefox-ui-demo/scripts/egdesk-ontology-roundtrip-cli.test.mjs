// Round l (L105): the two CLIs run as real processes (export, compare: exit codes and output). Split from egdesk-ontology-roundtrip.test.mjs
// because it spawns node; the gate's no-spawn guard lists it with the other process tests and it is run separately.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_PATH = path.join(HERE, '../overlay/resources/ontology/graph.json');
const seed = () => JSON.parse(readFileSync(SEED_PATH, 'utf8'));
const FUTURE = 'company-server@future';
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
