// Round l (L122): the seed-import CLI as a real process (exit codes, --json). Split from egdesk-ontology-seed-import.test.mjs because it spawns node
// (the gate's no-spawn guard blocks child processes in the in-process files); run it separately.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { exportGraphToSeed, writeSeedExport } from './egdesk-ontology-seed-export.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'egdesk-ontology-seed-import.mjs');
const seed = () => JSON.parse(readFileSync(path.join(HERE, '../overlay/resources/ontology/graph.json'), 'utf8'));
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

test('CLI: preview 1, apply 0, repeat 0, stale folder 3 (dangerous removal), missing db 2', async t => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-l122-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(seed());
  const { out } = await writeSeedExport(exportGraphToSeed(store.readGraph()), path.join(dir, 'seed'));
  store.close();
  const cpu = path.join(out, 'ontology', 'concepts', 'cpu.md');
  writeFileSync(cpu, `${readFileSync(cpu, 'utf8')}\nCLI에서 고친 문장.\n`);

  const preview = run('--db', dbPath, '--from', out);
  assert.equal(preview.status, 1, preview.stderr + preview.stdout);
  assert.match(preview.stdout, /미리보기\(쓰지 않음\)/);
  assert.match(preview.stdout, /cpu\[body\]/);
  const json = run('--db', dbPath, '--from', out, '--json');
  assert.equal(json.status, 1);
  assert.deepEqual(JSON.parse(json.stdout).view.nodes.changed.map(item => item.key), ['cpu']);

  const applied = run('--db', dbPath, '--from', out, '--apply');
  assert.equal(applied.status, 0, applied.stderr + applied.stdout);
  assert.match(applied.stdout, /적용함: chg-/);
  assert.equal(run('--db', dbPath, '--from', out).status, 0);

  // a folder exported before a MemBrain creation lacks its rows: removing them is dangerous
  const reopened = openOntologyStore({ dbPath });
  reopened.applySnapshotCreate({ mode: 'present', subject: { newConcept: { label: '새 서버', body: '# 새 서버\n\n본문' } }, components: [], body: '# 새 서버 · 현재\n\n본문', provenance: { confirmationId: 'mb' } });
  reopened.close();
  const refused = run('--db', dbPath, '--from', out, '--apply');
  assert.equal(refused.status, 3, refused.stderr + refused.stdout);
  assert.match(refused.stderr, /위험한 삭제/);
  assert.equal(run('--db', dbPath, '--from', out).status, 1);

  const missing = run('--db', path.join(dir, 'nope.sqlite'), '--from', out);
  assert.equal(missing.status, 2);
  assert.equal(existsSync(path.join(dir, 'nope.sqlite')), false, 'never creates a database');
  assert.equal(run('--db', dbPath).status, 2);
  assert.equal(run('--bogus').status, 2);
});
