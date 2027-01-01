import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  CODE_LINK_CONFIRMATIONS,
  CODE_LINK_RELATIONS,
  CODE_LINK_STATUSES,
  ONTOLOGY_STORE_SCHEMA_VERSION,
  openOntologyStore,
} from './egdesk-ontology-store.mjs';
import {
  createOntologyHttpHandler,
  handleOntologyHttp,
  openBoundOntologyStore,
  prepareOntologyProfileBinding,
} from './egdesk-ontology-http.mjs';
import { inspectSqliteRuntime } from './egdesk-sqlite-runtime.mjs';

const bundledGraphPath = fileURLToPath(new URL('../overlay/resources/ontology/graph.json', import.meta.url));
const rawGraph = readFileSync(bundledGraphPath);
const baseGraph = () => JSON.parse(rawGraph.toString('utf8'));
const REPO_A = '7453f0f31234567890abcdef1234567890abcdef';
const REPO_B = '05522aff71234567890abcdef1234567890abcde';

function storeFixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'eg-cl-store-')));
  const dbPath = path.join(dir, 'ontology.sqlite');
  const handles = [];
  t.after(() => {
    for (const h of handles) h.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    dbPath,
    open(opts = {}) {
      const store = openOntologyStore({ dbPath, ...opts });
      handles.push(store);
      return store;
    },
  };
}

function httpFixture(t) {
  const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'eg-cl-http-')));
  const profilePath = path.join(root, 'profile-a');
  const dataDir = path.join(root, 'data');
  mkdirSync(profilePath, { mode: 0o700 });
  writeFileSync(path.join(profilePath, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  mkdirSync(path.join(profilePath, 'chrome', 'resources', 'ontology'), { recursive: true, mode: 0o755 });
  writeFileSync(path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'), rawGraph, { mode: 0o600 });
  const binding = prepareOntologyProfileBinding({ profilePath, dataDir });
  const store = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore });
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, profilePath, dataDir, binding, store };
}

function authHeaders(binding) {
  return {
    'x-egdesk-ontology-profile': binding.profileId,
    'x-egdesk-ontology-token': binding.token,
  };
}

function mockRequest(method, reqUrl, headers = {}, body = null) {
  const chunks = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = reqUrl;
  req.headers = {
    host: '127.0.0.1:39218',
    ...(body !== null ? { 'content-type': 'application/json', 'content-length': String(chunks[0].length) } : {}),
    ...headers,
  };
  req.socket = { remoteAddress: '127.0.0.1' };
  return req;
}

async function dispatchHttp(options, method, reqUrl, headers = {}, body = null) {
  const sent = [];
  const handled = await handleOntologyHttp(
    mockRequest(method, reqUrl, headers, body),
    new URL(reqUrl, 'http://127.0.0.1:39218'),
    { ...options, send: (status, data, responseHeaders) => sent.push({ status, data, responseHeaders }) },
  );
  assert.ok(sent.length <= 1);
  return { handled, ...sent[0] };
}

function createPreR1Database(dbPath) {
  const seeded = openOntologyStore({ dbPath });
  seeded.importGraph(baseGraph(), { rawGraphJson: rawGraph, sourceLabel: 'pre-r1-fixture' });
  seeded.close();

  // Drop ontology_code_links to simulate a pre-R1 user_version=1 database on disk.
  const raw = new DatabaseSync(dbPath);
  try {
    raw.exec('DROP TABLE ontology_code_links;');
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(raw.prepare("SELECT name FROM sqlite_master WHERE name='ontology_code_links'").get(), undefined);
  } finally {
    raw.close();
  }
}

test('read-only previews never create or migrate a store and see uncheckpointed writes', t => {
  const fx = storeFixture(t);
  assert.throws(() => fx.open({ readOnly: true }));
  assert.deepEqual(readdirSync(fx.dir), []);
  createPreR1Database(fx.dbPath);
  const before = readFileSync(fx.dbPath);
  const old = fx.open({ readOnly: true });
  assert.deepEqual(old.readGraph(), baseGraph());
  assert.deepEqual(old.listCodeLinks(), []);
  old.close();
  assert.deepEqual(readdirSync(fx.dir), ['ontology.sqlite']);
  assert.deepEqual(readFileSync(fx.dbPath), before);
  const store = fx.open();
  const { link } = store.upsertCodeLink({ conceptId: 'egdesk.desk', repoId: REPO_A, filePath: 'src/desk.mjs' });
  const reader = fx.open({ readOnly: true });
  assert.deepEqual(reader.getCodeLink(link.id), link);
  assert.throws(() => reader.deleteCodeLink(link.id));
  assert.deepEqual(store.getCodeLink(link.id), link);
});

test('schema preserves PRAGMA user_version=1, upgrades pre-R1 stores safely, and uses lookup indexes', t => {
  assert.equal(ONTOLOGY_STORE_SCHEMA_VERSION, 1);
  assert.ok(CODE_LINK_RELATIONS.includes('implemented_in'));
  assert.deepEqual([...CODE_LINK_STATUSES], ['active', 'stale']);
  assert.deepEqual([...CODE_LINK_CONFIRMATIONS], ['proposed', 'confirmed']);

  const fx = storeFixture(t);
  createPreR1Database(fx.dbPath);

  // Reopen pre-R1 DB: must not throw UNSUPPORTED_ONTOLOGY_STORE and must keep user_version=1.
  const store = fx.open();
  assert.equal(store.integrity().ok, true);
  assert.deepEqual(store.readGraph(), baseGraph());
  assert.equal(store.status().schemaVersion, 1);

  const raw = new DatabaseSync(fx.dbPath);
  try {
    assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 1);
    const cols = raw.prepare('PRAGMA table_info(ontology_code_links)').all().map(r => r.name);
    for (const col of ['id', 'concept_id', 'repo_id', 'node_id', 'file_path', 'symbol_name', 'fingerprint', 'relation', 'note', 'source', 'status', 'created_at', 'updated_at']) {
      assert.ok(cols.includes(col), `missing column ${col}`);
    }
    const planConcept = raw.prepare("EXPLAIN QUERY PLAN SELECT * FROM ontology_code_links WHERE concept_id=? AND status='active'").all('egdesk.desk');
    assert.ok(planConcept.some(row => row.detail.includes('ontology_code_links_concept')));
    const planFile = raw.prepare('EXPLAIN QUERY PLAN SELECT * FROM ontology_code_links WHERE repo_id=? AND file_path=?').all(REPO_A, 'src/a.mjs');
    assert.ok(planFile.some(row => row.detail.includes('ontology_code_links_repo_file')));
  } finally {
    raw.close();
  }

  // Corrupt pre-R1 DB must never be mutated before failing integrity.
  const fxCorrupt = storeFixture(t);
  createPreR1Database(fxCorrupt.dbPath);
  const corruptDb = new DatabaseSync(fxCorrupt.dbPath);
  try {
    corruptDb.prepare('UPDATE ontology_concepts SET body=? WHERE id=?').run('tampered', baseGraph().nodes[0].id);
  } finally {
    corruptDb.close();
  }
  const beforeBytes = readFileSync(fxCorrupt.dbPath);
  assert.throws(() => fxCorrupt.open(), err => err.code === 'ONTOLOGY_STORE_CORRUPT');
  assert.deepEqual(readFileSync(fxCorrupt.dbPath), beforeBytes);
});

test('upsertCodeLink / addCodeLink CRUD, update by (concept_id, repo_id, node_id), confirmation basis, and ON DELETE CASCADE', t => {
  const fx = storeFixture(t);
  const store = fx.open();
  const g = baseGraph();
  const conceptA = g.nodes[0].id;
  const conceptB = g.nodes[1].id;

  // Uninitialized store rejects writes cleanly.
  assert.throws(
    () => store.upsertCodeLink({ conceptId: conceptA, repoId: REPO_A, filePath: 'apps/firefox-ui-demo/helper/store.mjs' }),
    err => err.code === 'ONTOLOGY_NOT_INITIALIZED' && err.httpStatus === 409,
  );

  store.importGraph(g, { rawGraphJson: rawGraph });
  const beforeStatus = store.status();

  // Unknown concept returns 404 ONTOLOGY_CONCEPT_NOT_FOUND.
  assert.throws(
    () => store.upsertCodeLink({ conceptId: 'no.such.concept', repoId: REPO_A, filePath: 'src/x.mjs' }),
    err => err.code === 'ONTOLOGY_CONCEPT_NOT_FOUND' && err.httpStatus === 404,
  );

  // Confirmed link without basis is rejected (design §14.4).
  assert.throws(
    () => store.upsertCodeLink({
      conceptId: conceptA,
      repoId: REPO_A,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs',
      symbolName: 'openDeskStore',
      confirmation: 'confirmed',
    }),
    err => err.code === 'CODE_LINK_BASIS_REQUIRED' && err.httpStatus === 400,
  );

  const t1 = '2026-12-30T10:00:00.000Z';
  const created = store.addCodeLink({
    conceptId: conceptA,
    repoId: REPO_A,
    filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs',
    symbolName: 'openDeskStore',
    fingerprint: 'fp-openDeskStore-v1',
    relation: 'implemented_in',
    note: 'Desk SQLite entrypoint',
    source: 'code-map',
    confirmation: 'confirmed',
    basis: 'chat-message:msg-101',
    commitSha: 'abcdef1234567890',
    declaredBy: 'agent-main',
  }, { now: t1 });

  assert.equal(created.created, true);
  assert.equal(created.updated, false);
  assert.equal(created.link.nodeId, 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs#openDeskStore');
  assert.equal(created.link.status, 'active');
  assert.equal(created.link.confirmation, 'confirmed');
  assert.equal(created.link.basis, 'chat-message:msg-101');
  assert.equal(created.link.commitSha, 'abcdef1234567890');
  assert.equal(created.link.createdAt, t1);
  assert.equal(created.link.updatedAt, t1);

  // Updating the same (conceptId, repoId, nodeId) preserves id and createdAt.
  const t2 = '2026-12-30T11:00:00.000Z';
  const updated = store.upsertCodeLink({
    conceptId: conceptA,
    repoId: REPO_A,
    nodeId: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs#openDeskStore',
    fingerprint: 'fp-openDeskStore-v2',
    relation: 'implemented_in',
    note: 'Desk SQLite entrypoint updated',
    source: 'code-map',
  }, { now: t2 });

  assert.equal(updated.created, false);
  assert.equal(updated.updated, true);
  assert.equal(updated.link.id, created.link.id);
  assert.equal(updated.link.createdAt, t1);
  assert.equal(updated.link.updatedAt, t2);
  assert.equal(updated.link.fingerprint, 'fp-openDeskStore-v2');
  assert.equal(updated.link.filePath, 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs');
  assert.equal(updated.link.symbolName, 'openDeskStore');

  // Conflicting explicit id for the same tuple fails with 409.
  assert.throws(
    () => store.upsertCodeLink({
      id: 'custom-other-id',
      conceptId: conceptA,
      repoId: REPO_A,
      nodeId: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs#openDeskStore',
    }),
    err => err.code === 'CODE_LINK_CONFLICT' && err.httpStatus === 409,
  );

  // Line-range anchor and file-level anchor both work.
  const lineLink = store.upsertCodeLink({
    conceptId: conceptB,
    repoId: REPO_B,
    nodeId: 'core/src/anchor.rs#L10-L42',
    fingerprint: 'span-hash-1',
    relation: 'tested_by',
  }, { now: t1 });
  assert.equal(lineLink.link.filePath, 'core/src/anchor.rs');
  assert.equal(lineLink.link.symbolName, 'L10-L42');

  // Graph read, status counts, and integrity stay intact.
  assert.deepEqual(store.readGraph(), g);
  assert.deepEqual(store.status().counts, beforeStatus.counts);
  assert.equal(store.status().graphHash, beforeStatus.graphHash);
  assert.equal(store.integrity().ok, true);

  // Verify ON DELETE CASCADE when a concept node is deleted.
  const extraFact = store.recordPersonFact({
    subjectId: conceptA,
    factText: 'Temporary concept fact for cascade verification',
    provenance: { source: 'test' },
  });
  const factLink = store.upsertCodeLink({
    conceptId: extraFact.nodeId,
    repoId: REPO_A,
    filePath: 'apps/firefox-ui-demo/helper/cascade.mjs',
    relation: 'documented_in',
  });
  assert.ok(store.getCodeLink(factLink.link.id));
  store.revertChange(extraFact.changeId);
  assert.equal(store.getCodeLink(factLink.link.id), null);
  assert.equal(store.integrity().ok, true);
});

test('secret policy, MEMORY_PROHIBITED hashes, path traversal, and symlink escape are strictly blocked', t => {
  const fx = storeFixture(t);
  const store = fx.open();
  const g = baseGraph();
  const conceptId = g.nodes[0].id;
  store.importGraph(g, { rawGraphJson: rawGraph });

  // Technical secrets (constructed synthetically so static repo scanners never false-positive).
  const syntheticSecrets = [
    'sk-' + 'proj-abcdef0123456789ABCDEF012345',
    'ghp_' + '0123456789abcdefghijklmnop',
    'github_pat_' + '0123456789abcdefghijklmnop',
    'AKIA' + '0123456789ABCDEF',
    'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sigvalue1234',
    '-----BEGIN ' + 'RSA PRIVATE KEY-----',
    '비밀번호: ' + 'hiddenpass9876',
    'sk\u200b-' + 'proj-abcdef0123456789ABCDEF012345',
  ];
  for (const secret of syntheticSecrets) {
    assert.throws(
      () => store.upsertCodeLink({
        conceptId,
        repoId: REPO_A,
        filePath: 'apps/firefox-ui-demo/helper/safe.mjs',
        note: `leak check ${secret}`,
      }),
      err => err.code === 'SECRET_POLICY_VIOLATION' && err.httpStatus === 400 && !err.message.includes(secret),
    );
  }
  assert.equal(store.listCodeLinks({ includeStale: true }).length, 0);

  // MEMORY_PROHIBITED salted hash check: forbid a fact on conceptId, then try storing it in a code link.
  const forbiddenPhrase = 'internal-codename-zephyr-42';
  const rec = store.recordPersonFact({
    subjectId: conceptId,
    factText: forbiddenPhrase,
    provenance: { source: 'test' },
  });
  store.applyMemoryForbid({ factId: rec.nodeId, provenance: { source: 'test' } });

  for (const variant of [forbiddenPhrase, '  INTERNAL-CODENAME-ZEPHYR-42  ', `line one\n${forbiddenPhrase}\nline three`]) {
    assert.throws(
      () => store.upsertCodeLink({
        conceptId,
        repoId: REPO_A,
        filePath: 'apps/firefox-ui-demo/helper/safe.mjs',
        note: variant,
      }),
      err => err.code === 'MEMORY_PROHIBITED' && err.httpStatus === 409,
    );
  }
  assert.equal(store.listCodeLinks({ includeStale: true }).length, 0);

  // Path & ID traversal / escape blocking.
  const badPaths = [
    '../outside.mjs',
    'apps/../outside.mjs',
    './apps/a.mjs',
    '/etc/passwd',
    '/' + 'Users' + '/sample/file.mjs',
    '~/file.mjs',
    'C:\\repo\\file.mjs',
    'apps\\file.mjs',
    'file:///etc/passwd',
    'apps/a//b.mjs',
    'apps/dir/',
    'apps/%2e%2e/secret.mjs',
    'apps/a.mjs?raw=1',
    'apps/a.mjs#sym',
    'apps/a\0b.mjs',
  ];
  for (const bad of badPaths) {
    assert.throws(
      () => store.upsertCodeLink({ conceptId, repoId: REPO_A, filePath: bad }),
      err => (err.code === 'INVALID_CODE_LINK_PATH' || err.code === 'INVALID_CODE_LINK') && err.httpStatus === 400,
    );
  }

  for (const badNodeId of ['../escape.mjs#fn', '/abs/path.mjs#fn', 'apps/a.mjs#bad/sym', 'apps/a.mjs#foo#bar', 'apps/a.mjs#']) {
    assert.throws(
      () => store.upsertCodeLink({ conceptId, repoId: REPO_A, nodeId: badNodeId }),
      err => (err.code === 'INVALID_CODE_LINK_PATH' || err.code === 'INVALID_CODE_LINK') && err.httpStatus === 400,
    );
  }

  // Contradictory nodeId vs filePath/symbolName is rejected.
  assert.throws(
    () => store.upsertCodeLink({ conceptId, repoId: REPO_A, filePath: 'apps/a.mjs', symbolName: 'Foo', nodeId: 'apps/a.mjs#Bar' }),
    err => err.code === 'INVALID_CODE_LINK' && err.httpStatus === 400,
  );
  assert.throws(
    () => store.upsertCodeLink({ conceptId, repoId: REPO_A, filePath: 'apps/a.mjs', nodeId: 'apps/b.mjs#Foo' }),
    err => err.code === 'INVALID_CODE_LINK_PATH' && err.httpStatus === 400,
  );

  // Reserved ids cannot be created.
  for (const reserved of ['stale', 'export']) {
    assert.throws(
      () => store.upsertCodeLink({ id: reserved, conceptId, repoId: REPO_A, filePath: 'apps/a.mjs' }),
      err => err.code === 'INVALID_CODE_LINK' && err.httpStatus === 400,
    );
  }

  // Symlink escape detection when local repoRoot is supplied.
  const repoRoot = path.join(fx.dir, 'repo');
  const outsideFile = path.join(fx.dir, 'outside.mjs');
  mkdirSync(path.join(repoRoot, 'src'), { recursive: true, mode: 0o700 });
  writeFileSync(outsideFile, 'export const secret = 1;\n', { mode: 0o600 });
  writeFileSync(path.join(repoRoot, 'src', 'real.mjs'), 'export const ok = 1;\n', { mode: 0o600 });
  symlinkSync(outsideFile, path.join(repoRoot, 'src', 'linked.mjs'));

  assert.throws(
    () => store.upsertCodeLink({ conceptId, repoId: REPO_A, filePath: 'src/linked.mjs' }, { repoRoot }),
    err => err.code === 'INVALID_CODE_LINK_PATH' && err.httpStatus === 400,
  );
  const realRes = store.upsertCodeLink({ conceptId, repoId: REPO_A, filePath: 'src/real.mjs' }, { repoRoot });
  assert.equal(realRes.created, true);
});

test('turn concepts only project live public product identifiers in the current workspace', t => {
  const fx = storeFixture(t);
  const store = fx.open();
  store.importGraph(baseGraph(), { rawGraphJson: rawGraph });
  const filePath = 'src/desk.mjs';
  const query = { repoId: REPO_A, repoRoot: fx.dir, filePaths: [filePath] };
  const declaration = { conceptId: 'egdesk.desk', repoId: REPO_A, filePath, fingerprint: 'fp1',
    confirmation: 'confirmed', basis: 'chat-message:private-evidence', commitSha: 'af12345', note: 'private note' };
  store.addCodeLink(declaration);
  store.addCodeLink({ ...declaration, repoId: REPO_B, conceptId: 'egdesk.card' });
  store.addCodeLink({ ...declaration, filePath: 'src/other.mjs', conceptId: 'egdesk.card' });
  const reader = fx.open({ readOnly: true });
  const read = () => reader.turnCodeConcepts(query);
  const expected = [{ conceptId: 'egdesk.desk', filePath, relation: 'implemented_in', confirmation: 'confirmed',
    nodeId: filePath, fingerprint: 'fp1' }];
  assert.deepEqual(read(), expected);
  const raw = new DatabaseSync(fx.dbPath);
  t.after(() => raw.close());
  const concept = JSON.parse(raw.prepare('SELECT payload_json FROM ontology_concepts WHERE id=?').get(declaration.conceptId).payload_json);
  const envelope = JSON.parse(raw.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get().envelope_json);
  const put = value => raw.prepare('UPDATE ontology_concepts SET payload_json=? WHERE id=?').run(JSON.stringify(value), declaration.conceptId);
  for (const hidden of [{ scope: { agentProfileId: 'other' } }, { redacted: true }, { doNotRemember: true },
    { provenance: { ownerAgentId: 'other' } }, { memoryPolicy: 'private' }, { about: 'other' }, { type: 'fact' },
    { wikiWorkspace: 'another' }, { path: 'private/thing.md' }, { capability: true }, { status: 'deleted' }]) {
    put({ ...concept, ...hidden });
    assert.deepEqual(read(), []);
  }
  put(concept);
  const meta = value => raw.prepare('UPDATE ontology_meta SET envelope_json=? WHERE id=1').run(JSON.stringify(value));
  for (const exclusion of [{ wikiWorkspaces: ['another'] }, { tombstones: [{ conceptId: declaration.conceptId }] },
    { prohibitions: [declaration.conceptId] }, { membrainLog: [{ kind: 'forbid', removed: [{ key: declaration.conceptId }] }] }]) {
    meta({ ...envelope, ...exclusion });
    assert.deepEqual(read(), []);
  }
  meta(envelope);
  assert.deepEqual(read(), expected);
  raw.prepare("UPDATE ontology_code_links SET status='stale'").run();
  assert.deepEqual(read(), []);
});

test('markCodeLinksStale detects changes, supports recovery, isolates files/repos, and respects includeStale', t => {
  const fx = storeFixture(t);
  const store = fx.open();
  const g = baseGraph();
  const conceptA = g.nodes[0].id;
  const conceptB = g.nodes[1].id;
  store.importGraph(g, { rawGraphJson: rawGraph });

  const linkFoo = store.upsertCodeLink({
    conceptId: conceptA,
    repoId: REPO_A,
    filePath: 'apps/helper/mod.mjs',
    symbolName: 'Mod.foo',
    fingerprint: 'fp-foo-1',
  }, { now: '2026-12-30T10:00:00.000Z' }).link;
  const linkBar = store.upsertCodeLink({
    conceptId: conceptA,
    repoId: REPO_A,
    filePath: 'apps/helper/mod.mjs',
    symbolName: 'Mod.bar',
    fingerprint: 'fp-bar-1',
  }, { now: '2026-12-30T10:00:01.000Z' }).link;
  const linkOtherRepo = store.upsertCodeLink({
    conceptId: conceptB,
    repoId: REPO_B,
    filePath: 'apps/helper/mod.mjs',
    symbolName: 'Mod.foo',
    fingerprint: 'fp-foo-1',
  }, { now: '2026-12-30T10:00:02.000Z' }).link;

  // Fingerprint check: Mod.foo changed, Mod.bar unchanged; REPO_B untouched.
  const staleRes = store.markCodeLinksStale({
    repoId: REPO_A,
    filePath: 'apps/helper/mod.mjs',
    fingerprints: {
      'apps/helper/mod.mjs#Mod.foo': 'fp-foo-2',
      'apps/helper/mod.mjs#Mod.bar': 'fp-bar-1',
    },
  }, { now: '2026-12-30T10:05:00.000Z' });

  assert.equal(staleRes.evaluatedCount, 2);
  assert.equal(staleRes.markedStaleCount, 1);
  assert.equal(staleRes.recoveredCount, 0);
  assert.deepEqual(staleRes.staleIds, [linkFoo.id]);
  assert.deepEqual(staleRes.recoveredIds, []);

  // Default listCodeLinks hides stale; includeStale: true reveals it.
  const activeOnly = store.listCodeLinks({ repoId: REPO_A, filePath: 'apps/helper/mod.mjs' });
  assert.deepEqual(activeOnly.map(l => l.id), [linkBar.id]);
  const withStale = store.listCodeLinks({ repoId: REPO_A, filePath: 'apps/helper/mod.mjs', includeStale: true });
  assert.deepEqual(withStale.map(l => [l.id, l.status, l.staleReason]), [
    [linkBar.id, 'active', null],
    [linkFoo.id, 'stale', 'fingerprint_changed'],
  ]);
  assert.equal(store.getCodeLink(linkOtherRepo.id).status, 'active');

  // Fingerprint reverts back to fp-foo-1 -> recovers to active!
  const recoverRes = store.markCodeLinksStale({
    repoId: REPO_A,
    filePath: 'apps/helper/mod.mjs',
    fingerprints: { 'apps/helper/mod.mjs#Mod.foo': 'fp-foo-1' },
  }, { now: '2026-12-30T10:06:00.000Z' });

  assert.equal(recoverRes.markedStaleCount, 0);
  assert.equal(recoverRes.recoveredCount, 1);
  assert.deepEqual(recoverRes.recoveredIds, [linkFoo.id]);
  assert.equal(store.getCodeLink(linkFoo.id).status, 'active');
  assert.equal(store.getCodeLink(linkFoo.id).staleReason, null);
  assert.equal(store.getCodeLink(linkFoo.id).staleAt, null);

  // Explicit null fingerprint marks missing node stale.
  const missingRes = store.markCodeLinksStale({
    repoId: REPO_A,
    nodeIds: ['apps/helper/mod.mjs#Mod.bar'],
    fingerprints: { 'apps/helper/mod.mjs#Mod.bar': null },
  });
  assert.equal(missingRes.markedStaleCount, 1);
  assert.equal(store.getCodeLink(linkBar.id).staleReason, 'node_missing');

  // Direct file invalidation without fingerprints marks remaining active links in that file stale.
  const fileRes = store.markCodeLinksStale({ repoId: REPO_A, filePath: 'apps/helper/mod.mjs' });
  assert.equal(fileRes.markedStaleCount, 1);
  assert.deepEqual(fileRes.staleIds, [linkFoo.id]);
  assert.equal(store.getCodeLink(linkOtherRepo.id).status, 'active');

  // Delete single link.
  const del1 = store.deleteCodeLink(linkFoo.id);
  assert.equal(del1.deleted, true);
  assert.equal(del1.link.id, linkFoo.id);
  assert.equal(store.deleteCodeLink(linkFoo.id).deleted, false);
});

test('exportCodeLinksJsonl produces byte-identical deterministic JSONL independent of insertion order', t => {
  const fx1 = storeFixture(t);
  const fx2 = storeFixture(t);
  const s1 = fx1.open();
  const s2 = fx2.open();
  const g = baseGraph();
  s1.importGraph(g, { rawGraphJson: rawGraph });
  s2.importGraph(g, { rawGraphJson: rawGraph });

  assert.equal(s1.exportCodeLinksJsonl(), '');

  const items = [
    { conceptId: g.nodes[2].id, repoId: REPO_B, filePath: 'src/z.mjs', symbolName: 'zeta', fingerprint: 'fp-z', relation: 'tested_by', note: 'Z link' },
    { conceptId: g.nodes[0].id, repoId: REPO_A, filePath: 'src/a.mjs', symbolName: 'alpha', fingerprint: 'fp-a', relation: 'implemented_in', note: 'A link' },
    { conceptId: g.nodes[0].id, repoId: REPO_A, filePath: 'src/b.mjs', fingerprint: 'fp-b', relation: 'documented_in', status: 'stale', staleReason: 'fingerprint_changed' },
  ];
  const fixedNow = '2026-12-30T12:00:00.000Z';
  for (const item of items) s1.upsertCodeLink(item, { now: fixedNow });
  for (const item of [...items].reverse()) s2.upsertCodeLink(item, { now: fixedNow });

  const out1 = s1.exportCodeLinksJsonl();
  const out2 = s2.exportCodeLinksJsonl();
  assert.equal(out1, out2);

  const lines = out1.trim().split('\n');
  assert.equal(lines.length, 3);
  for (const line of lines) {
    const parsed = JSON.parse(line);
    const keys = Object.keys(parsed);
    assert.deepEqual(keys, [...keys].sort(), 'exported JSONL object keys must be deterministically sorted');
  }

  // Filtered exports narrow by repoId and conceptId.
  const onlyRepoA = s1.exportCodeLinksJsonl({ repoId: REPO_A }).trim().split('\n').map(l => JSON.parse(l));
  assert.equal(onlyRepoA.length, 2);
  assert.ok(onlyRepoA.every(row => row.repoId === REPO_A));
  const onlyConcept2 = s1.exportCodeLinksJsonl({ conceptId: g.nodes[2].id }).trim().split('\n').map(l => JSON.parse(l));
  assert.equal(onlyConcept2.length, 1);
  assert.equal(onlyConcept2[0].repoId, REPO_B);
});

test('HTTP routes enforce loopback, Origin, profile, and token guards fail-closed before any store access', async t => {
  const { binding } = httpFixture(t);
  let opens = 0;
  const options = {
    binding,
    store: () => { opens += 1; throw new Error('store should not be opened'); },
    runtime: inspectSqliteRuntime(),
  };

  const endpoints = [
    ['GET', '/ontology/code-links', null],
    ['POST', '/ontology/code-links', { conceptId: 'egdesk.desk', repoId: REPO_A, filePath: 'src/a.mjs' }],
    ['DELETE', '/ontology/code-links/cl-0123456789abcdef01234567', null],
    ['POST', '/ontology/code-links/stale', { repoId: REPO_A, filePath: 'src/a.mjs' }],
    ['GET', '/ontology/code-links/export', null],
  ];

  for (const [method, endpoint, body] of endpoints) {
    // Untrusted origin -> 403
    assert.equal((await dispatchHttp(options, method, endpoint, { ...authHeaders(binding), origin: 'https://evil.example' }, body)).status, 403);
    // Cross-site fetch metadata -> 403
    assert.equal((await dispatchHttp(options, method, endpoint, { ...authHeaders(binding), 'sec-fetch-site': 'cross-site' }, body)).status, 403);
    // Wrong profile -> 409
    assert.equal((await dispatchHttp(options, method, endpoint, { ...authHeaders(binding), 'x-egdesk-ontology-profile': '0'.repeat(64) }, body)).status, 409);
    // Missing profile -> 409
    assert.equal((await dispatchHttp(options, method, endpoint, { 'x-egdesk-ontology-token': binding.token }, body)).status, 409);
    // Wrong token -> 403
    assert.equal((await dispatchHttp(options, method, endpoint, { ...authHeaders(binding), 'x-egdesk-ontology-token': '0'.repeat(64) }, body)).status, 403);
    // Missing binding -> 503
    assert.equal((await dispatchHttp({ ...options, binding: null }, method, endpoint, authHeaders(binding), body)).status, 503);
  }

  // Bad query params & unknown body keys & encoded DELETE traversal fail closed before store access.
  assert.equal((await dispatchHttp(options, 'GET', '/ontology/code-links?unknown=1', authHeaders(binding))).status, 400);
  assert.equal((await dispatchHttp(options, 'GET', '/ontology/code-links?includeStale=maybe', authHeaders(binding))).status, 400);
  assert.equal((await dispatchHttp(options, 'GET', '/ontology/code-links?repoId=a&repoId=b', authHeaders(binding))).status, 400);
  assert.equal((await dispatchHttp(options, 'GET', '/ontology/code-links/export?includeStale=1', authHeaders(binding))).status, 400);
  assert.equal((await dispatchHttp(options, 'POST', '/ontology/code-links', authHeaders(binding), { conceptId: 'x', repoId: REPO_A, filePath: 'a.mjs', repoRoot: '/tmp' })).status, 400);
  assert.equal((await dispatchHttp(options, 'DELETE', '/ontology/code-links/..%2Fescape', authHeaders(binding))).status, 400);
  assert.equal((await dispatchHttp(options, 'DELETE', '/ontology/code-links/stale', authHeaders(binding))).status, 404);
  assert.equal((await dispatchHttp(options, 'DELETE', '/ontology/code-links/export', authHeaders(binding))).status, 404);
  assert.equal(opens, 0);
});

test('full loopback HTTP integration: create, upsert, filter, stale/recover, NDJSON export, delete, and fail-closed errors', async t => {
  const { binding, store } = httpFixture(t);
  const g = baseGraph();
  const conceptId = g.nodes[0].id;

  let handler;
  const server = createServer((req, res) => void handler(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  handler = createOntologyHttpHandler({ binding, store, runtime: inspectSqliteRuntime(), port });
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  // 1. POST create -> 201
  const createRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({
      conceptId,
      repoId: REPO_A,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
      symbolName: 'OntologyStore.upsertCodeLink',
      fingerprint: 'fp-http-v1',
      relation: 'implemented_in',
      note: 'R1 store implementation',
      source: 'code-map',
    }),
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.headers.get('cache-control'), 'no-store');
  assert.equal(createRes.headers.get('x-egdesk-ontology-profile'), binding.profileId);
  const createdBody = await createRes.json();
  assert.equal(createdBody.created, true);
  const linkId = createdBody.link.id;

  // 2. POST update same tuple -> 200
  const updateRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({
      conceptId,
      repoId: REPO_A,
      nodeId: 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs#OntologyStore.upsertCodeLink',
      fingerprint: 'fp-http-v2',
      relation: 'implemented_in',
      note: 'R1 store implementation v2',
    }),
  });
  assert.equal(updateRes.status, 200);
  const updatedBody = await updateRes.json();
  assert.equal(updatedBody.created, false);
  assert.equal(updatedBody.updated, true);
  assert.equal(updatedBody.link.id, linkId);
  assert.equal(updatedBody.link.fingerprint, 'fp-http-v2');

  // GET /ontology/graph remains byte-identical after code-link create/update.
  const graphBeforeProhib = await fetch(`${base}/ontology/graph`, { headers: authHeaders(binding) });
  assert.equal(graphBeforeProhib.status, 200);
  assert.deepEqual(await graphBeforeProhib.json(), g);

  // 3. POST missing concept -> 404 ONTOLOGY_CONCEPT_NOT_FOUND
  const missingConceptRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ conceptId: 'missing.concept', repoId: REPO_A, filePath: 'src/a.mjs' }),
  });
  assert.equal(missingConceptRes.status, 404);
  assert.equal((await missingConceptRes.json()).code, 'ONTOLOGY_CONCEPT_NOT_FOUND');

  // 4. POST secret payload -> 400 SECRET_POLICY_VIOLATION and zero secret echo
  const syntheticToken = 'sk-' + 'proj-999988887777666655554444';
  const secretRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ conceptId, repoId: REPO_A, filePath: 'src/secret.mjs', note: `bad ${syntheticToken}` }),
  });
  assert.equal(secretRes.status, 400);
  const secretText = await secretRes.text();
  assert.equal(JSON.parse(secretText).code, 'SECRET_POLICY_VIOLATION');
  assert.equal(secretText.includes(syntheticToken), false);

  // 4b. POST confirmed without basis -> 400 CODE_LINK_BASIS_REQUIRED; bad content-type -> 415; bad JSON -> 400; >32KiB -> 413
  const noBasisRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ conceptId, repoId: REPO_A, filePath: 'src/confirm.mjs', confirmation: 'confirmed' }),
  });
  assert.equal(noBasisRes.status, 400);
  assert.equal((await noBasisRes.json()).code, 'CODE_LINK_BASIS_REQUIRED');

  const badTypeRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'text/plain' },
    body: 'not json',
  });
  assert.equal(badTypeRes.status, 415);

  const badJsonRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: '{bad',
  });
  assert.equal(badJsonRes.status, 400);

  const tooBigRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ conceptId, repoId: REPO_A, filePath: 'src/big.mjs', note: 'a'.repeat(40000) }),
  });
  assert.equal(tooBigRes.status, 413);

  // 4c. POST MEMORY_PROHIBITED via HTTP returns 409 without echoing forbidden text.
  const forbiddenVal = 'http-forbidden-codename-77';
  const factRec = store.recordPersonFact({
    subjectId: conceptId,
    factText: forbiddenVal,
    provenance: { source: 'test' },
  });
  store.applyMemoryForbid({ factId: factRec.nodeId, provenance: { source: 'test' } });
  const prohibRes = await fetch(`${base}/ontology/code-links`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ conceptId, repoId: REPO_A, filePath: 'src/prohib.mjs', note: forbiddenVal }),
  });
  assert.equal(prohibRes.status, 409);
  const prohibText = await prohibRes.text();
  assert.equal(JSON.parse(prohibText).code, 'MEMORY_PROHIBITED');
  assert.equal(prohibText.includes(forbiddenVal), false);

  // 4d. Prototype keys in fingerprints do not pollute or crash.
  const protoRes = await fetch(`${base}/ontology/code-links/stale`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: `{"repoId":"${REPO_A}","fingerprints":{"__proto__":"fp-1","constructor":"fp-2"}}`,
  });
  assert.equal(protoRes.status, 200);
  assert.equal(({}).polluted, undefined);

  // 5. POST /ontology/code-links/stale -> marks stale, GET filters by includeStale
  const staleRes = await fetch(`${base}/ontology/code-links/stale`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({
      repoId: REPO_A,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
      fingerprints: { 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs#OntologyStore.upsertCodeLink': 'fp-http-v3' },
    }),
  });
  assert.equal(staleRes.status, 200);
  const staleBody = await staleRes.json();
  assert.equal(staleBody.markedStaleCount, 1);

  const listActive = await fetch(`${base}/ontology/code-links?conceptId=${encodeURIComponent(conceptId)}&repoId=${REPO_A}`, {
    headers: authHeaders(binding),
  });
  assert.equal(listActive.status, 200);
  assert.equal((await listActive.json()).count, 0);

  const listAll = await fetch(`${base}/ontology/code-links?conceptId=${encodeURIComponent(conceptId)}&repoId=${REPO_A}&includeStale=true`, {
    headers: authHeaders(binding),
  });
  assert.equal(listAll.status, 200);
  const listAllBody = await listAll.json();
  assert.equal(listAllBody.count, 1);
  assert.equal(listAllBody.links[0].status, 'stale');

  // 6. GET /ontology/code-links/export -> raw application/x-ndjson; charset=utf-8
  const exportRes = await fetch(`${base}/ontology/code-links/export?repoId=${REPO_A}`, {
    headers: authHeaders(binding),
  });
  assert.equal(exportRes.status, 200);
  assert.equal(exportRes.headers.get('content-type'), 'application/x-ndjson; charset=utf-8');
  assert.equal(exportRes.headers.get('cache-control'), 'no-store');
  assert.equal(exportRes.headers.get('x-egdesk-ontology-profile'), binding.profileId);
  const ndjson = await exportRes.text();
  assert.ok(ndjson.endsWith('\n'));
  const exportedRows = ndjson.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(exportedRows.length, 1);
  assert.equal(exportedRows[0].id, linkId);
  assert.equal(exportedRows[0].status, 'stale');

  // 7. Recover via matching fingerprint
  const recoverRes = await fetch(`${base}/ontology/code-links/stale`, {
    method: 'POST',
    headers: { ...authHeaders(binding), 'content-type': 'application/json' },
    body: JSON.stringify({
      repoId: REPO_A,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
      fingerprints: { 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs#OntologyStore.upsertCodeLink': 'fp-http-v2' },
    }),
  });
  assert.equal(recoverRes.status, 200);
  assert.equal((await recoverRes.json()).recoveredCount, 1);

  // 8. DELETE -> 200, second DELETE -> 404
  const delRes = await fetch(`${base}/ontology/code-links/${encodeURIComponent(linkId)}`, {
    method: 'DELETE',
    headers: authHeaders(binding),
  });
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).deleted, true);

  const delAgain = await fetch(`${base}/ontology/code-links/${encodeURIComponent(linkId)}`, {
    method: 'DELETE',
    headers: authHeaders(binding),
  });
  assert.equal(delAgain.status, 404);
  assert.equal((await delAgain.json()).code, 'ONTOLOGY_CODE_LINK_NOT_FOUND');

  // 9. GET /ontology/graph stays unaffected by code-link rows (no code-link fields leaked into graph).
  const graphRes = await fetch(`${base}/ontology/graph`, { headers: authHeaders(binding) });
  assert.equal(graphRes.status, 200);
  const graphBody = await graphRes.json();
  assert.equal(Object.hasOwn(graphBody, 'codeLinks'), false);
  assert.equal(graphBody.nodes.length, g.nodes.length);
});
