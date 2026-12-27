// x-07 (EGDESK_PERF_FAST_BRIDGE_BOOT, default off):
// Proves:
// 1. (a) In-process validateFirefoxProfile() matches subprocess validate-firefox-profile.mjs
//    and readOntologyProfileBinding() OFF vs ON returns 100% identical bindings and errors.
// 2. (b) Async fs/promises bridgeSourceFilesAsync / computeBridgeBuildHashAsync /
//    createDeferredBridgeBuild match sync bridgeSourceFiles / computeBridgeBuildHash 100%,
//    stay fail-closed before ready, and defer hashing past listen().
// 3. (c) OntologyStore warm open (PRAGMA quick_check), isInitialized(), and ontologyHealth()
//    cache match OFF 100%, preserve all corruption/error invariants, and invalidate on both
//    in-process writes (total_changes) and external SQLite writes (PRAGMA data_version).
// 4. (d) Parallel Promise.all engine probes in claude-engine-auth.mjs and
//    antigravity-engine-auth.mjs match OFF 100% across all outcomes while overlapping I/O.
// 5. Real isolated codex-bridge-server.mjs OFF vs ON produces identical /health,
//    /ontology/health, and /v1/state responses (EGUARD-safe).
// 6. Static invariants (BRIDGE_COMPOSITION registration, zero overlay/UI edits) and
//    git show BASE_COMMIT (d3b03d8511477b57ea7c59d66ea11ee08c9ec693) vs pinned
//    CANDIDATE_COMMIT off-path byte-identity and runtime equivalence (EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateFirefoxProfile } from './validate-firefox-profile.mjs';
import {
  bridgeBuildState,
  bridgeSourceFiles,
  bridgeSourceFilesAsync,
  computeBridgeBuildHash,
  computeBridgeBuildHashAsync,
  createDeferredBridgeBuild,
  startBridgeBuild,
  startDeferredBridgeBuild,
  waitForBridgeBuild,
} from '../helper/egdesk-bridge-build.mjs';
import {
  ontologyHealth,
  ontologyStoragePaths,
  openBoundOntologyStore,
  prepareOntologyProfileBinding,
  readOntologyProfileBinding,
} from '../helper/egdesk-ontology-http.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { inspectSqliteRuntime } from '../helper/egdesk-sqlite-runtime.mjs';
import { probeClaudeEngine } from '../helper/claude-engine-auth.mjs';
import { probeAntigravityEngine } from '../helper/antigravity-engine-auth.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const VALIDATOR_SCRIPT = path.join(APP_DIR, 'scripts', 'validate-firefox-profile.mjs');
const BUNDLED_GRAPH_PATH = path.join(APP_DIR, 'overlay', 'resources', 'ontology', 'graph.json');
const BUNDLED_GRAPH_BYTES = fs.readFileSync(BUNDLED_GRAPH_PATH);

const PROFILE_MARKER = ['.egde' + 'sk', 'dedicated', 'firefox', 'profile'].join('-');
const BASE_COMMIT = 'd3b03d8511477b57ea7c59d66ea11ee08c9ec693';
const CANDIDATE_COMMIT = 'a039498237cfce6be82d48a356adcfa86341267c';
const HEX64 = /^[a-f0-9]{64}$/;

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function isGuardError(err) {
  const msg = String(err?.message || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (isGuardError(err)) return { ok: false, guarded: true, reason: 'git blocked by guard (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

function withFastBootEnv(value, fn) {
  const prev = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
  if (value === undefined) delete process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
  else process.env.EGDESK_PERF_FAST_BRIDGE_BOOT = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
    else process.env.EGDESK_PERF_FAST_BRIDGE_BOOT = prev;
  }
}

async function withFastBootEnvAsync(value, fn) {
  const prev = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
  if (value === undefined) delete process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
  else process.env.EGDESK_PERF_FAST_BRIDGE_BOOT = value;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.EGDESK_PERF_FAST_BRIDGE_BOOT;
    else process.env.EGDESK_PERF_FAST_BRIDGE_BOOT = prev;
  }
}

function makeTempProfileFixture(t, name = 'profile-x07') {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-x07-')));
  const profilePath = path.join(root, name);
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(profilePath, { mode: 0o700 });
  fs.writeFileSync(
    path.join(profilePath, PROFILE_MARKER),
    'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n',
    { mode: 0o600 },
  );
  fs.mkdirSync(path.join(profilePath, 'chrome', 'resources', 'ontology'), { recursive: true, mode: 0o755 });
  fs.writeFileSync(
    path.join(profilePath, 'chrome', 'resources', 'ontology', 'graph.json'),
    BUNDLED_GRAPH_BYTES,
    { mode: 0o600 },
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }));
  return { root, profilePath, dataDir };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// =========================================================================
// 1. (a) Profile validation and binding OFF vs ON exact equivalence
// =========================================================================

test('(a) profile validation and readOntologyProfileBinding: OFF vs ON match 100% on valid and invalid inputs (EGUARD-safe)', (t) => {
  const { root, profilePath, dataDir } = makeTempProfileFixture(t);

  // Check if in-process validator is allowed (fs metadata on homedir under guard.mjs)
  let inProcessValid;
  try {
    inProcessValid = validateFirefoxProfile(profilePath);
  } catch (err) {
    if (isGuardError(err)) { t.skip('profile validation blocked by guard (EGUARD)'); return; }
    throw err;
  }
  assert.equal(inProcessValid, profilePath);

  // Prepare binding under ON (in-process)
  const bindingOn = withFastBootEnv('on', () => prepareOntologyProfileBinding({ profilePath, dataDir }));
  const readOn = withFastBootEnv('on', () => readOntologyProfileBinding(profilePath));
  assert.deepEqual(readOn, bindingOn);

  // Compare with OFF (subprocess) when child_process is not blocked by guard
  let sub;
  try {
    sub = spawnSync(process.execPath, [VALIDATOR_SCRIPT, profilePath], { encoding: 'utf8', timeout: 10000 });
  } catch (err) {
    if (isGuardError(err)) { t.skip('subprocess comparison blocked by guard (EGUARD)'); return; }
    throw err;
  }
  if (sub.error && isGuardError(sub.error)) { t.skip('subprocess comparison blocked by guard (EGUARD)'); return; }
  assert.equal(sub.status, 0, sub.stderr);
  assert.equal(sub.stdout.trim(), inProcessValid);

  const readOff = withFastBootEnv('off', () => readOntologyProfileBinding(profilePath));
  assert.deepEqual(readOn, readOff);
  assert.equal(Buffer.compare(Buffer.from(JSON.stringify(readOn)), Buffer.from(JSON.stringify(readOff))), 0);

  // Invalid inputs must produce identical error messages under OFF and ON
  const unmarked = path.join(root, 'unmarked');
  fs.mkdirSync(unmarked, { mode: 0o700 });
  const badMarker = path.join(root, 'bad-marker');
  fs.mkdirSync(badMarker, { mode: 0o700 });
  fs.writeFileSync(path.join(badMarker, PROFILE_MARKER), 'WRONG\n', { mode: 0o600 });
  const symlinkProfile = path.join(root, 'symlink-profile');
  fs.symlinkSync(profilePath, symlinkProfile);

  const invalidCases = [
    '',
    null,
    'relative/path',
    `${profilePath}/`,
    `${profilePath}\n`,
    unmarked,
    badMarker,
    symlinkProfile,
    path.join(root, 'missing-dir'),
  ];
  for (const input of invalidCases) {
    let errOff = null;
    let errOn = null;
    try { withFastBootEnv('off', () => readOntologyProfileBinding(input)); } catch (e) { errOff = e.message; }
    try { withFastBootEnv('on', () => readOntologyProfileBinding(input)); } catch (e) { errOn = e.message; }
    assert.ok(errOff, `OFF must reject ${String(input)}`);
    assert.equal(errOn, errOff, `ON error must match OFF for ${String(input)}`);
  }
});

// =========================================================================
// 2. (b) Async bridge build hash & deferred build OFF vs ON equivalence
// =========================================================================

test('(b) bridgeSourceFilesAsync and computeBridgeBuildHashAsync match sync 100% on virtual and real helper graphs', async () => {
  const root = path.resolve('/virtual-x07/helper');
  const entry = path.join(root, 'codex-bridge-server.mjs');
  const files = {
    'codex-bridge-server.mjs': "import { a } from './a.mjs'\nimport './side.mjs'\nconst late = await import('./late.mjs')\n",
    'a.mjs': "export { b } from './nested/b.mjs'\r\nexport const a = 1\r\n",
    'nested/b.mjs': "import { a } from '../a.mjs'\nconst worker = new URL('../worker.mjs', import.meta.url)\nexport const b = 2\n",
    'side.mjs': "import '../outside.mjs'\nimport './gone.mjs'\n",
    'late.mjs': 'export default 3\n',
    'worker.mjs': 'process.exit(0)\n',
    'unused.mjs': 'export const unused = true\n',
  };
  const syncRead = file => {
    const name = path.relative(root, file).split(path.sep).join('/');
    if (!Object.hasOwn(files, name)) throw Object.assign(new Error(`missing ${name}`), { code: 'ENOENT' });
    return files[name];
  };
  const asyncReads = [];
  const asyncRead = async file => {
    asyncReads.push(file);
    await new Promise(resolve => setImmediate(resolve));
    return syncRead(file);
  };

  assert.deepEqual(
    await bridgeSourceFilesAsync({ entry, readFile: asyncRead }),
    bridgeSourceFiles({ entry, readFile: syncRead }),
  );
  assert.equal(
    asyncReads.filter(f => f.endsWith(`${path.sep}a.mjs`)).length,
    1,
    'cyclic module is read exactly once in async traversal',
  );
  assert.equal(
    await computeBridgeBuildHashAsync({ entry, readFile: asyncRead }),
    computeBridgeBuildHash({ entry, readFile: syncRead }),
  );

  // Real helper/ checkout parity
  const syncRealFiles = bridgeSourceFiles();
  const asyncRealFiles = await bridgeSourceFilesAsync();
  assert.deepEqual(asyncRealFiles, syncRealFiles, 'real helper file graph matches 100%');
  const syncHash = computeBridgeBuildHash();
  const asyncHash = await computeBridgeBuildHashAsync();
  assert.match(asyncHash, HEX64);
  assert.equal(asyncHash, syncHash, 'real helper build hash matches 100%');
});

test('(b) createDeferredBridgeBuild and startBridgeBuild defer safely before ready and match OFF once ready', async () => {
  // Custom slow async compute
  let release;
  let calls = 0;
  const expectedHash = 'd'.repeat(64);
  const deferred = createDeferredBridgeBuild({
    now: () => 1234,
    compute: () => {
      calls += 1;
      return new Promise(resolve => { release = () => resolve(expectedHash); });
    },
  });
  assert.ok(Object.isFrozen(deferred));
  assert.equal(deferred.buildHash, null);
  assert.equal(deferred.startedAt, 1234);
  assert.equal(calls, 0, 'does not start hashing until startDeferredBridgeBuild is called');
  assert.deepEqual(
    bridgeBuildState(deferred, 'e'.repeat(64)),
    { buildHash: null, startedAt: 1234, sourceMismatch: false },
    'fail-closed before ready: never reports false mismatch',
  );

  const p1 = startDeferredBridgeBuild(deferred);
  const p2 = waitForBridgeBuild(deferred);
  await Promise.resolve();
  assert.equal(calls, 1, 'coalesces concurrent start/wait calls');
  release();
  await Promise.all([p1, p2]);
  assert.equal(deferred.buildHash, expectedHash);
  assert.deepEqual(
    bridgeBuildState(deferred, expectedHash),
    { buildHash: expectedHash, startedAt: 1234, sourceMismatch: false },
  );
  assert.deepEqual(
    bridgeBuildState(deferred, 'e'.repeat(64)),
    { buildHash: expectedHash, startedAt: 1234, sourceMismatch: true },
  );

  // Failure and malformed hash never reject and keep buildHash null
  const failing = createDeferredBridgeBuild({ now: () => 9, compute: async () => { throw new Error('EACCES'); } });
  await waitForBridgeBuild(failing);
  assert.deepEqual({ ...failing }, { buildHash: null, startedAt: 9 });

  const invalid = createDeferredBridgeBuild({ now: () => 11, compute: async () => 'not-a-hash' });
  await waitForBridgeBuild(invalid);
  assert.deepEqual({ ...invalid }, { buildHash: null, startedAt: 11 });

  // startBridgeBuild() OFF vs ON parity
  const offBuild = withFastBootEnv('off', () => startBridgeBuild({ now: () => 77 }));
  assert.match(offBuild.buildHash, HEX64);
  const onBuild = withFastBootEnv('on', () => startBridgeBuild({ now: () => 77 }));
  assert.equal(onBuild.buildHash, null, 'ON defers computation until listen/wait');
  await waitForBridgeBuild(onBuild);
  assert.equal(onBuild.buildHash, offBuild.buildHash);
  assert.equal(onBuild.startedAt, offBuild.startedAt);
});

// =========================================================================
// 3. (c) OntologyStore warm open, isInitialized(), and /health cache
// =========================================================================

test('(c) OntologyStore fastOpen, isInitialized, quickIntegrity, and ontologyHealth cache match OFF 100% and preserve all corruption checks', async (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-x07-onto-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }));
  const runtime = inspectSqliteRuntime();
  const binding = Object.freeze({ profileId: 'a'.repeat(64), token: 'b'.repeat(64) });

  // Prepare baseline under dataDir
  const dataOff = path.join(root, 'data-off');
  const dataOn = path.join(root, 'data-on');
  for (const dataDir of [dataOff, dataOn]) {
    const { baselinePath } = ontologyStoragePaths({ dataDir, profileId: binding.profileId });
    fs.writeFileSync(baselinePath, BUNDLED_GRAPH_BYTES, { mode: 0o600 });
  }

  // Cold open OFF vs ON
  const storeOffCold = withFastBootEnv('off', () => openBoundOntologyStore({ binding, dataDir: dataOff, openStore: openOntologyStore }));
  const storeOnCold = withFastBootEnv('on', () => openBoundOntologyStore({ binding, dataDir: dataOn, openStore: openOntologyStore }));
  assert.equal(storeOnCold.isInitialized(), true);
  assert.equal(storeOnCold.isInitialized(), storeOffCold.status().initialized);
  assert.deepEqual(storeOnCold.readGraph(), storeOffCold.readGraph());
  assert.deepEqual(storeOnCold.exportArchive().rawGraphJson, storeOffCold.exportArchive().rawGraphJson);
  assert.deepEqual(storeOnCold.integrity(), { ok: true, issues: [] });
  assert.deepEqual(storeOnCold.quickIntegrity(), { ok: true, issues: [] });
  storeOffCold.close();
  storeOnCold.close();

  // Warm reopen OFF vs ON
  const storeOff = withFastBootEnv('off', () => openBoundOntologyStore({ binding, dataDir: dataOff, openStore: openOntologyStore }));
  const storeOn = withFastBootEnv('on', () => openBoundOntologyStore({ binding, dataDir: dataOn, openStore: openOntologyStore }));
  t.after(() => { storeOff.close(); storeOn.close(); });
  assert.deepEqual(storeOn.readGraph(), storeOff.readGraph());

  // ontologyHealth OFF vs ON (cache miss + cache hit + defensive copy)
  const hOff = await withFastBootEnvAsync('off', () => ontologyHealth({ binding, store: storeOff, runtime }));
  const hOn1 = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  const hOn2 = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  const stripTime = h => ({ ...h, baseline: h.baseline ? { ...h.baseline, import: { ...h.baseline.import, importedAt: 'T' } } : null });
  assert.deepEqual(stripTime(hOn1), stripTime(hOff));
  assert.deepEqual(hOn2, hOn1);

  // Mutating returned object does not poison the cache
  hOn2.baseline.integrity.ok = false;
  const hOn3 = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  assert.equal(hOn3.baseline.integrity.ok, true);

  // Verify cache avoids re-calling status()/integrity() when key is unchanged
  let statusCalls = 0;
  let integrityCalls = 0;
  const origStatus = storeOn.status.bind(storeOn);
  const origIntegrity = storeOn.integrity.bind(storeOn);
  storeOn.status = () => { statusCalls += 1; return origStatus(); };
  storeOn.integrity = () => { integrityCalls += 1; return origIntegrity(); };
  await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  assert.equal(statusCalls, 0, 'cached ontologyHealth skips status() when DB is unchanged');
  assert.equal(integrityCalls, 0, 'cached ontologyHealth skips integrity() when DB is unchanged');

  // In-process write invalidates cache via total_changes()
  const keyBefore = storeOn.healthCacheKey();
  const firstConcept = storeOn.readGraph().nodes.find(n => n.type !== 'place');
  storeOn.applyPlaceObservations({
    boardId: 'board-x07',
    boardTitle: 'X07 Board',
    topics: [{ conceptId: firstConcept.id }],
    turnId: 'turn-x07',
    at: Date.now(),
  });
  const keyAfter = storeOn.healthCacheKey();
  assert.notEqual(keyAfter, keyBefore);
  statusCalls = 0;
  integrityCalls = 0;
  const hAfterWrite = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  assert.equal(statusCalls, 1, 'in-process write invalidated cache');
  assert.equal(integrityCalls, 1);
  assert.equal(hAfterWrite.ready, true);
  assert.notEqual(hAfterWrite.baseline.graphHash, hOn1.baseline.graphHash);

  // External SQLite modification invalidates cache via PRAGMA data_version
  const { dbPath: dbOnPath } = ontologyStoragePaths({ dataDir: dataOn, profileId: binding.profileId });
  const ext = new DatabaseSync(dbOnPath);
  try {
    const firstNode = storeOn.readGraph().nodes[0];
    ext.prepare('UPDATE ontology_concepts SET body=? WHERE id=?').run('tampered-body', firstNode.id);
  } finally {
    ext.close();
  }
  statusCalls = 0;
  const hCorruptOn = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  const hCorruptOff = await withFastBootEnvAsync('off', () => ontologyHealth({ binding, store: storeOn, runtime }));
  assert.equal(statusCalls, 2, 'external write invalidated cache (1 ON recompute + 1 OFF)');
  assert.equal(hCorruptOn.ready, false);
  assert.deepEqual(hCorruptOn, hCorruptOff);

  // Closed store returns ready=false matching OFF
  storeOn.close();
  const hClosedOn = await withFastBootEnvAsync('on', () => ontologyHealth({ binding, store: storeOn, runtime }));
  const hClosedOff = await withFastBootEnvAsync('off', () => ontologyHealth({ binding, store: storeOn, runtime }));
  assert.equal(hClosedOn.ready, false);
  assert.deepEqual(hClosedOn, hClosedOff);

  // Corruption and unsupported DB invariants with fastOpen: true
  const emptyPath = path.join(root, 'empty.sqlite');
  fs.writeFileSync(emptyPath, '', { mode: 0o600 });
  assert.throws(() => openOntologyStore({ dbPath: emptyPath, fastOpen: true }), err => err.code === 'ONTOLOGY_STORE_CORRUPT');
  assert.equal(fs.readFileSync(emptyPath).length, 0);

  const unrelatedPath = path.join(root, 'unrelated.sqlite');
  const unrelated = new DatabaseSync(unrelatedPath);
  unrelated.exec("CREATE TABLE user_data(v TEXT); INSERT INTO user_data VALUES ('keep')");
  unrelated.close();
  fs.chmodSync(unrelatedPath, 0o600);
  const unrelatedBytes = fs.readFileSync(unrelatedPath);
  assert.throws(() => openOntologyStore({ dbPath: unrelatedPath, fastOpen: true }), err => err.code === 'UNSUPPORTED_ONTOLOGY_STORE');
  assert.deepEqual(fs.readFileSync(unrelatedPath), unrelatedBytes);

  const brokenPath = path.join(root, 'broken.sqlite');
  fs.writeFileSync(brokenPath, 'not a sqlite file at all', { mode: 0o600 });
  assert.throws(() => openOntologyStore({ dbPath: brokenPath, fastOpen: true }), err => err.code === 'ONTOLOGY_STORE_CORRUPT');

  const metaMismatchPath = path.join(root, 'mismatch.sqlite');
  const mismatchStore = openOntologyStore({ dbPath: metaMismatchPath });
  mismatchStore.importGraph(JSON.parse(BUNDLED_GRAPH_BYTES.toString('utf8')));
  mismatchStore.close();
  const mdb = new DatabaseSync(metaMismatchPath);
  mdb.exec('DELETE FROM ontology_meta');
  mdb.close();
  assert.throws(() => openOntologyStore({ dbPath: metaMismatchPath, fastOpen: true }), err => err.code === 'ONTOLOGY_STORE_CORRUPT');
});

// =========================================================================
// 4. (d) Parallel engine probes OFF vs ON exact equivalence + overlap proof
// =========================================================================

test('(d) probeClaudeEngine and probeAntigravityEngine: OFF vs ON match 100% and overlap I/O under ON', async () => {
  const fixedNow = () => 1_700_000_000_000;
  const resolveFake = () => '/fake/bin/cli';

  // Claude probe scenarios
  const claudeScenarios = [
    {
      name: 'signed-in',
      ver: { status: 0, stdout: '2.1.332 (Claude Code)\n' },
      auth: { status: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'test@example.invalid' }) },
    },
    {
      name: 'signed-out-exit-1',
      ver: { status: 0, stdout: '2.1.332 (Claude Code)\n' },
      auth: { status: 1, stdout: JSON.stringify({ loggedIn: false }) },
    },
    {
      name: 'version-fail-auth-throw',
      ver: { status: 1, stdout: '' },
      authThrow: true,
    },
    {
      name: 'version-throw-auth-bad-json',
      verThrow: true,
      auth: { status: 0, stdout: '{bad' },
    },
  ];
  for (const sc of claudeScenarios) {
    const run = async (_exe, args) => {
      if (args[0] === '--version') {
        if (sc.verThrow) throw new Error('boom');
        return sc.ver;
      }
      if (sc.authThrow) throw new Error('boom');
      return sc.auth;
    };
    const off = await probeClaudeEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'off' }, resolve: resolveFake, run, now: fixedNow });
    const on = await probeClaudeEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'on' }, resolve: resolveFake, run, now: fixedNow });
    assert.deepEqual(on, off, `claude scenario ${sc.name}`);
  }

  // Claude parallelism proof
  const runMeasuredClaude = async flag => {
    let active = 0;
    let maxActive = 0;
    const t0 = performance.now();
    const res = await probeClaudeEngine({
      env: { EGDESK_PERF_FAST_BRIDGE_BOOT: flag },
      resolve: resolveFake,
      now: fixedNow,
      run: async (_exe, args) => {
        active += 1;
        if (active > maxActive) maxActive = active;
        await new Promise(resolve => setTimeout(resolve, 60));
        active -= 1;
        if (args[0] === '--version') return { status: 0, stdout: '2.1.332 (Claude Code)\n' };
        return { status: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) };
      },
    });
    return { res, maxActive, elapsedMs: performance.now() - t0 };
  };
  const claudeOff = await runMeasuredClaude('off');
  const claudeOn = await runMeasuredClaude('on');
  assert.deepEqual(claudeOn.res, claudeOff.res);
  assert.equal(claudeOff.maxActive, 1, 'OFF runs Claude probes serially');
  assert.equal(claudeOn.maxActive, 2, 'ON runs Claude probes in parallel');
  assert.ok(claudeOn.elapsedMs < claudeOff.elapsedMs, `ON (${claudeOn.elapsedMs.toFixed(1)}ms) must be faster than OFF (${claudeOff.elapsedMs.toFixed(1)}ms)`);

  // Antigravity probe scenarios
  const agyScenarios = [
    {
      name: 'signed-in',
      ver: { status: 0, stdout: 'antigravity 1.5.25\n', stderr: '' },
      models: { status: 0, stdout: 'gemini-3-pro (default)\ngemini-3-flash\n', stderr: '' },
    },
    {
      name: 'signed-out',
      ver: { status: 0, stdout: '1.5.25\n', stderr: '' },
      models: { status: 1, stdout: '', stderr: 'not logged in' },
    },
    {
      name: 'empty-models',
      ver: { status: 0, stdout: '1.5.25\n', stderr: '' },
      models: { status: 0, stdout: '', stderr: '' },
    },
    {
      name: 'errors',
      verThrow: true,
      modelsThrow: true,
    },
  ];
  for (const sc of agyScenarios) {
    const run = async (_exe, args) => {
      if (args[0] === '--version') {
        if (sc.verThrow) throw new Error('boom');
        return sc.ver;
      }
      if (sc.modelsThrow) throw new Error('boom');
      return sc.models;
    };
    const off = await probeAntigravityEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'off' }, cwd: os.tmpdir(), resolve: resolveFake, run, now: fixedNow });
    const on = await probeAntigravityEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'on' }, cwd: os.tmpdir(), resolve: resolveFake, run, now: fixedNow });
    assert.deepEqual(on, off, `antigravity scenario ${sc.name}`);
  }

  // Antigravity parallelism proof
  const runMeasuredAgy = async flag => {
    let active = 0;
    let maxActive = 0;
    const t0 = performance.now();
    const res = await probeAntigravityEngine({
      env: { EGDESK_PERF_FAST_BRIDGE_BOOT: flag },
      cwd: os.tmpdir(),
      resolve: resolveFake,
      now: fixedNow,
      run: async (_exe, args) => {
        active += 1;
        if (active > maxActive) maxActive = active;
        await new Promise(resolve => setTimeout(resolve, 60));
        active -= 1;
        if (args[0] === '--version') return { status: 0, stdout: '1.5.25\n', stderr: '' };
        return { status: 0, stdout: 'gemini-3-pro\n', stderr: '' };
      },
    });
    return { res, maxActive, elapsedMs: performance.now() - t0 };
  };
  const agyOff = await runMeasuredAgy('off');
  const agyOn = await runMeasuredAgy('on');
  assert.deepEqual(agyOn.res, agyOff.res);
  assert.equal(agyOff.maxActive, 1, 'OFF runs Antigravity probes serially');
  assert.equal(agyOn.maxActive, 2, 'ON runs Antigravity probes in parallel');
  assert.ok(agyOn.elapsedMs < agyOff.elapsedMs, `ON (${agyOn.elapsedMs.toFixed(1)}ms) must be faster than OFF (${agyOff.elapsedMs.toFixed(1)}ms)`);
});

// =========================================================================
// 5. Real isolated codex-bridge-server.mjs OFF vs ON equivalence (EGUARD-safe)
// =========================================================================

test('real isolated codex-bridge-server.mjs: OFF vs ON /health, /ontology/health, and /v1/state match 100% (EGUARD-safe)', async (t) => {
  try {
    const probe = spawnSync(process.execPath, ['-e', '0'], { timeout: 5000 });
    if (probe.error && isGuardError(probe.error)) { t.skip('spawn blocked by guard (EGUARD)'); return; }
  } catch (err) {
    if (isGuardError(err)) { t.skip('spawn blocked by guard (EGUARD)'); return; }
    throw err;
  }

  const { root, profilePath, dataDir } = makeTempProfileFixture(t, 'bridge-profile');
  const binding = withFastBootEnv('on', () => prepareOntologyProfileBinding({ profilePath, dataDir }));
  // Pre-seed warm DB once so both runs measure warm startup equivalence
  const warmInit = openBoundOntologyStore({ binding, dataDir, openStore: openOntologyStore });
  warmInit.close();

  const stubDir = path.join(root, 'stubs');
  fs.mkdirSync(stubDir, { recursive: true, mode: 0o700 });
  const fakeHome = path.join(root, 'home');
  fs.mkdirSync(fakeHome, { recursive: true, mode: 0o700 });
  const fakeCodex = path.join(stubDir, 'fake-codex');
  fs.writeFileSync(fakeCodex, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const fakeClaude = path.join(stubDir, 'fake-claude');
  fs.writeFileSync(fakeClaude, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.332 (Claude Code)"; exit 0; fi\necho \'{"loggedIn":false}\'\nexit 1\n', { mode: 0o755 });
  const fakeAgy = path.join(stubDir, 'fake-agy');
  fs.writeFileSync(fakeAgy, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.5.25"; exit 0; fi\necho "not logged in" >&2\nexit 1\n', { mode: 0o755 });

  const expectedHash = computeBridgeBuildHash();
  const wrongHash = expectedHash.startsWith('0') ? '1'.repeat(64) : '0'.repeat(64);

  async function runBridgeOnce(flag) {
    const bridgePort = await getFreePort();
    const appPort = await getFreePort();
    const child = spawn(process.execPath, [path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs')], {
      cwd: APP_DIR,
      env: {
        ...process.env,
        HOME: fakeHome,
        EGDESK_DATA_DIR: dataDir,
        EGDESK_FIREFOX_PROFILE: profilePath,
        EGDESK_BRIDGE_PORT: String(bridgePort),
        EGDESK_APP_SERVER_PORT: String(appPort),
        EGDESK_CODEX_BIN: fakeCodex,
        EGDESK_CLAUDE_BIN: fakeClaude,
        EGDESK_AGY_BIN: fakeAgy,
        EGDESK_PERF_FAST_BRIDGE_BOOT: flag,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const base = `http://127.0.0.1:${bridgePort}`;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`bridge listen timeout (${flag})`)), 10000);
        let out = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', chunk => {
          out += chunk;
          if (out.includes('listening on http://127.0.0.1:')) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.once('exit', code => {
          clearTimeout(timer);
          reject(new Error(`bridge exited early (${code})`));
        });
      });

      const health1 = await (await fetch(`${base}/health`)).json();
      const health2 = await (await fetch(`${base}/health`)).json();
      const ontoHealth = await (await fetch(`${base}/ontology/health`, {
        headers: {
          'x-egdesk-ontology-profile': binding.profileId,
          'x-egdesk-ontology-token': binding.token,
        },
      })).json();
      const stateMatch = await (await fetch(`${base}/v1/state`, {
        headers: { 'x-egdesk-overlay-build': expectedHash },
      })).json();
      const stateMismatch = await (await fetch(`${base}/v1/state`, {
        headers: { 'x-egdesk-overlay-build': wrongHash },
      })).json();

      return { health1, health2, ontoHealth, stateMatch, stateMismatch };
    } finally {
      if (child.exitCode === null && !child.killed) {
        await new Promise(resolve => {
          const to = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
          child.once('exit', () => { clearTimeout(to); resolve(); });
          child.kill('SIGTERM');
        });
      }
    }
  }

  const off = await runBridgeOnce('off');
  const on = await runBridgeOnce('on');

  const normHealth = h => ({ ...h, port: 0, process: { ...h.process, pid: 0 } });
  assert.deepEqual(normHealth(on.health1), normHealth(off.health1), '/health first response matches 100%');
  assert.deepEqual(normHealth(on.health2), normHealth(off.health2), '/health cached response matches 100%');
  assert.equal(on.health1.bridge.buildHash, expectedHash);
  assert.equal(on.health1.ontology.ready, true);
  assert.deepEqual(on.ontoHealth, off.ontoHealth, '/ontology/health matches 100%');

  const normState = s => ({
    bridge: { buildHash: s.bridge.buildHash, sourceMismatch: s.bridge.sourceMismatch },
    capabilities: s.capabilities,
    chatStorageReady: s.chatStorageReady,
    profileStorageReady: s.profileStorageReady,
    deskStorageReady: s.deskStorageReady,
  });
  assert.deepEqual(normState(on.stateMatch), normState(off.stateMatch), '/v1/state (matching build) matches 100%');
  assert.deepEqual(normState(on.stateMismatch), normState(off.stateMismatch), '/v1/state (mismatching build) matches 100%');
  assert.equal(on.stateMatch.bridge.sourceMismatch, false);
  assert.equal(on.stateMismatch.bridge.sourceMismatch, true);
});

// =========================================================================
// 6. Static invariants + git show off-path byte-identity & runtime parity
// =========================================================================

test('static invariants: BRIDGE_COMPOSITION registration and default-off flag gating', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_FAST_BRIDGE_BOOT'));
  assert.equal(
    BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_PERF_FAST_BRIDGE_BOOT').length,
    1,
  );
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /if \(process\.env\.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on'\) void startDeferredBridgeBuild\(bridgeBuild\)/);
  assert.match(bridgeSrc, /if \(process\.env\.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on'\) await waitForBridgeBuild\(bridgeBuild\)/);
});

test('off-path byte-identity and runtime equivalence via git show (BASE_COMMIT d3b03d85 vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  assert.match(CANDIDATE_COMMIT, /^[0-9a-f]{40}$/, 'CANDIDATE_COMMIT must be a pinned 40-char commit SHA');
  assert.notEqual(CANDIDATE_COMMIT, '0'.repeat(40), 'CANDIDATE_COMMIT must be pinned');

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (diffFiles.guarded) { t.skip(diffFiles.reason); return; }
  assert.ok(diffFiles.ok, diffFiles.reason);

  const changed = diffFiles.out.trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(changed, [
    'apps/firefox-ui-demo/helper/antigravity-engine-auth.mjs',
    'apps/firefox-ui-demo/helper/claude-engine-auth.mjs',
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-bridge-build.mjs',
    'apps/firefox-ui-demo/helper/egdesk-ontology-http.mjs',
    'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/scripts/validate-firefox-profile.mjs',
  ], 'zero overlay/UI files may be touched');

  // 1. egdesk-real-engine-check.mjs outside BRIDGE_COMPOSITION flag line is byte-identical to BASE_COMMIT
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  assert.equal(
    candCheck.out.replace(/\n           'EGDESK_PERF_FAST_BRIDGE_BOOT',[^\n]*/, ''),
    baseCheck.out,
    'egdesk-real-engine-check.mjs outside flag is byte-identical to B',
  );

  // 2. codex-bridge-server.mjs outside flag lines/imports is byte-identical to BASE_COMMIT
  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  assert.ok(baseBridge.ok && candBridge.ok);
  const stripBridge = src => src
    .replace(
      "import { bridgeBuildState, expectedOverlayBuild, startBridgeBuild, startDeferredBridgeBuild, waitForBridgeBuild } from './egdesk-bridge-build.mjs'",
      "import { bridgeBuildState, expectedOverlayBuild, startBridgeBuild } from './egdesk-bridge-build.mjs'",
    )
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT \(default off\)[^\n]*/g, '');
  assert.equal(stripBridge(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside flag is byte-identical to B');

  // 3. egdesk-bridge-build.mjs outside flag block/lines is byte-identical to BASE_COMMIT
  const baseBuild = gitShow(BASE_COMMIT, 'helper/egdesk-bridge-build.mjs');
  const candBuild = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-bridge-build.mjs');
  assert.ok(baseBuild.ok && candBuild.ok);
  const stripBuild = src => src
    .replace("\nimport { readFile as readFileAsync } from 'node:fs/promises' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)", '')
    .replace(
      "\n  if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' && compute === computeBridgeBuildHash) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    return createDeferredBridgeBuild({ now })\n  }",
      '',
    )
    .replace(/\n\n\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN[\s\S]*?\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-END/, '');
  assert.equal(stripBuild(candBuild.out), baseBuild.out, 'egdesk-bridge-build.mjs outside flag is byte-identical to B');

  // 4. egdesk-ontology-store.mjs outside flag block/lines is byte-identical to BASE_COMMIT
  const baseStore = gitShow(BASE_COMMIT, 'helper/egdesk-ontology-store.mjs');
  const candStore = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-ontology-store.mjs');
  assert.ok(baseStore.ok && candStore.ok);
  const stripStore = src => src
    .replace('constructor({ dbPath, fastOpen = false } = {}) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)', 'constructor({ dbPath } = {}) {')
    .replace(
      'const result = fastOpen === true ? this.quickIntegrity() : this.integrity(); // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)',
      'const result = this.integrity();',
    )
    .replace(/\n\n  \/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN[\s\S]*?\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-END/, '');
  assert.equal(stripStore(candStore.out), baseStore.out, 'egdesk-ontology-store.mjs outside flag is byte-identical to B');

  // 5. egdesk-ontology-http.mjs outside flag lines is byte-identical to BASE_COMMIT
  const baseOntoHttp = gitShow(BASE_COMMIT, 'helper/egdesk-ontology-http.mjs');
  const candOntoHttp = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-ontology-http.mjs');
  assert.ok(baseOntoHttp.ok && candOntoHttp.ok);
  const stripOntoHttp = src => src
    .replace("\nimport { validateFirefoxProfile } from '../scripts/validate-firefox-profile.mjs' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)", '')
    .replace(
      "  if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    let validated = null\n    try { validated = validateFirefoxProfile(profilePath) } catch {}\n    if (validated === profilePath) return profilePath\n  } else {\n    const result = spawnSync(process.execPath, [VALIDATOR, profilePath], { encoding: 'utf8', timeout: 10000, maxBuffer: 8192 })\n    if (result.status === 0 && result.stdout.trim() === profilePath) return profilePath\n  }",
      "  const result = spawnSync(process.execPath, [VALIDATOR, profilePath], { encoding: 'utf8', timeout: 10000, maxBuffer: 8192 })\n  if (result.status === 0 && result.stdout.trim() === profilePath) return profilePath",
    )
    .replace(
      "    const fastBoot = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    opened = fastBoot ? openStore({ dbPath, fastOpen: true }) : openStore({ dbPath }) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    const initialized = fastBoot && typeof opened.isInitialized === 'function' ? opened.isInitialized() : opened.status().initialized // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    if (!initialized) {",
      '    opened = openStore({ dbPath })\n    if (!opened.status().initialized) {',
    )
    .replace(
      "    const integrity = fastBoot && typeof opened.quickIntegrity === 'function' ? opened.quickIntegrity() : opened.integrity() // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n    if (!integrity.ok) throw new Error('Ontology integrity check failed')",
      "    if (!opened.integrity().ok) throw new Error('Ontology integrity check failed')",
    )
    .replace(/\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN[\s\S]*?\/\/ EGDESK_PERF_FAST_BRIDGE_BOOT-END\n\n/, '')
    .replace(
      "      const cacheKey = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' && typeof store?.healthCacheKey === 'function' ? store.healthCacheKey() : null // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n      const cached = cacheKey ? ontologyHealthCache.get(store) : null // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n      if (cached && cached.key === cacheKey) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n        ready = cached.ready\n        detail = cached.detail ? structuredClone(cached.detail) : null\n      } else {\n        const status = await store.status()\n        detail = publicSummary(status)\n        const integrity = await store.integrity()\n        ready = detail?.initialized === true && integrity?.ok === true\n        detail = { ...detail, sourceMode: status?.initialized ? (status.sourceDocumentCount > 0 ? 'graph-and-archived-documents' : 'graph-only') : null, integrity: { ok: integrity?.ok === true } }\n        if (cacheKey) ontologyHealthCache.set(store, { key: cacheKey, ready, detail: structuredClone(detail) }) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n      }",
      "      const status = await store.status()\n      detail = publicSummary(status)\n      const integrity = await store.integrity()\n      ready = detail?.initialized === true && integrity?.ok === true\n      detail = { ...detail, sourceMode: status?.initialized ? (status.sourceDocumentCount > 0 ? 'graph-and-archived-documents' : 'graph-only') : null, integrity: { ok: integrity?.ok === true } }",
    );
  assert.equal(stripOntoHttp(candOntoHttp.out), baseOntoHttp.out, 'egdesk-ontology-http.mjs outside flag is byte-identical to B');

  // 5b. claude-engine-auth.mjs, antigravity-engine-auth.mjs, and validate-firefox-profile.mjs outside flag/export blocks are byte-identical to B
  const baseClaude = gitShow(BASE_COMMIT, 'helper/claude-engine-auth.mjs');
  const candClaude = gitShow(CANDIDATE_COMMIT, 'helper/claude-engine-auth.mjs');
  assert.ok(baseClaude.ok && candClaude.ok);
  const stripClaude = src => src.replace(
    /  const readVersion = async \(\) => \{[\s\S]*?    auth = await readAuth\(\)\n  \}/,
    "  let version = null, auth = null\n  try {\n    const answer = await run(executable, ['--version'], { ...launch, maxBytes: 4096 })\n    version = answer?.status === 0 ? parseClaudeVersion(answer.stdout) : null\n  } catch { version = null }\n  try {\n    // Exit 1 with valid JSON is the logged-out answer, so stdout is read regardless.\n    const answer = await run(executable, ['auth', 'status', '--json'], { ...launch, maxBytes: 65536 })\n    auth = typeof answer?.stdout === 'string' ? claudeAuthFromCliStatus(answer.stdout) : null\n  } catch { auth = null }",
  );
  assert.equal(stripClaude(candClaude.out), baseClaude.out, 'claude-engine-auth.mjs outside flag is byte-identical to B');

  const baseAgy = gitShow(BASE_COMMIT, 'helper/antigravity-engine-auth.mjs');
  const candAgy = gitShow(CANDIDATE_COMMIT, 'helper/antigravity-engine-auth.mjs');
  assert.ok(baseAgy.ok && candAgy.ok);
  const stripAgy = src => src.replace(
    /    const readVersion = async \(\) => \{[\s\S]*?      auth = modelsResult\.auth\n    \}\n  \} finally \{/,
    "    try {\n      const answer = await run(executable, ['--version'], { ...launch, timeoutMs: Math.min(timeoutMs, 5000), maxBytes: 4096 })\n      version = answer?.status === 0 ? parseAntigravityVersion(answer.stdout) : null\n    } catch { version = null }\n\n    try {\n      const answer = await run(executable, ['models'], { ...launch, maxBytes: 131_072 })\n      if (answer?.status === 0) {\n        models = parseAntigravityModels(answer.stdout)\n        auth = models?.length ? { ...SIGNED_IN } : { ...UNKNOWN_AUTH }\n      } else if (answer && AUTH_ERROR_PATTERN.test(`${answer.stderr || ''}\\n${answer.stdout || ''}`)) {\n        auth = { ...SIGNED_OUT }\n      }\n    } catch { auth = { ...UNKNOWN_AUTH } }\n  } finally {",
  );
  assert.equal(stripAgy(candAgy.out), baseAgy.out, 'antigravity-engine-auth.mjs outside flag is byte-identical to B');

  const baseVal = gitShow(BASE_COMMIT, 'scripts/validate-firefox-profile.mjs');
  const candVal = gitShow(CANDIDATE_COMMIT, 'scripts/validate-firefox-profile.mjs');
  assert.ok(baseVal.ok && candVal.ok);
  assert.equal(
    candVal.out.slice(0, candVal.out.indexOf('// EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN')).replace("import { fileURLToPath } from 'node:url'; // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)\n", ''),
    baseVal.out.slice(0, baseVal.out.indexOf('const defaultProfile = path.join(')) + '\n' + baseVal.out.slice(baseVal.out.indexOf('function reject(message)'), baseVal.out.indexOf('try {')),
    'validate-firefox-profile.mjs header outside flag block is byte-identical to B',
  );

  // 6. Runtime off-path byte-identical JSON outputs directly from git show BASE_COMMIT vs CANDIDATE_COMMIT
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-x07-off-rt-'));
  const baseSub = path.join(tmpDir, 'base');
  const candSub = path.join(tmpDir, 'cand');
  fs.mkdirSync(path.join(baseSub, 'helper'), { recursive: true });
  fs.mkdirSync(path.join(baseSub, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(candSub, 'helper'), { recursive: true });
  fs.mkdirSync(path.join(candSub, 'scripts'), { recursive: true });
  try {
    const materialize = async (commit, rootDir, entries) => {
      const seen = new Set();
      const copy = async rel => {
        if (seen.has(rel)) return;
        seen.add(rel);
        const res = gitShow(commit, rel);
        assert.ok(res.ok, `git show failed for ${commit}:${rel}`);
        const dest = path.join(rootDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await writeFile(dest, res.out);
        if (rel.endsWith('.mjs')) {
          for (const match of res.out.matchAll(/^\s*(?:import|export)\b[^'\n]*\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/gm)) {
            await copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
          }
        }
      };
      for (const entry of entries) await copy(entry);
    };
    const entries = [
      'helper/egdesk-bridge-build.mjs',
      'helper/claude-engine-auth.mjs',
      'helper/antigravity-engine-auth.mjs',
      'helper/egdesk-ontology-store.mjs',
      'helper/egdesk-ontology-http.mjs',
    ];
    await materialize(BASE_COMMIT, baseSub, entries);
    await materialize(CANDIDATE_COMMIT, candSub, entries);

    const baseBuildMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/egdesk-bridge-build.mjs')).href}?b=${BASE_COMMIT}`);
    const candBuildMod = await import(`${pathToFileURL(path.join(candSub, 'helper/egdesk-bridge-build.mjs')).href}?c=${CANDIDATE_COMMIT}`);
    const baseClaudeMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/claude-engine-auth.mjs')).href}?b=${BASE_COMMIT}`);
    const candClaudeMod = await import(`${pathToFileURL(path.join(candSub, 'helper/claude-engine-auth.mjs')).href}?c=${CANDIDATE_COMMIT}`);
    const baseAgyMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/antigravity-engine-auth.mjs')).href}?b=${BASE_COMMIT}`);
    const candAgyMod = await import(`${pathToFileURL(path.join(candSub, 'helper/antigravity-engine-auth.mjs')).href}?c=${CANDIDATE_COMMIT}`);
    const baseStoreMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/egdesk-ontology-store.mjs')).href}?b=${BASE_COMMIT}`);
    const candStoreMod = await import(`${pathToFileURL(path.join(candSub, 'helper/egdesk-ontology-store.mjs')).href}?c=${CANDIDATE_COMMIT}`);
    const baseHttpMod = await import(`${pathToFileURL(path.join(baseSub, 'helper/egdesk-ontology-http.mjs')).href}?b=${BASE_COMMIT}`);
    const candHttpMod = await import(`${pathToFileURL(path.join(candSub, 'helper/egdesk-ontology-http.mjs')).href}?c=${CANDIDATE_COMMIT}`);

    // (i) startBridgeBuild off-path byte identity on same virtual input
    const vEntry = path.resolve('/v/helper/entry.mjs');
    const vFiles = { 'entry.mjs': "import './a.mjs'\n", 'a.mjs': 'export const a = 1\n' };
    const vRead = f => vFiles[path.basename(f)];
    const bHash = baseBuildMod.startBridgeBuild({ now: () => 5, compute: () => baseBuildMod.computeBridgeBuildHash({ entry: vEntry, readFile: vRead }) });
    const cHash = withFastBootEnv('off', () => candBuildMod.startBridgeBuild({ now: () => 5, compute: () => candBuildMod.computeBridgeBuildHash({ entry: vEntry, readFile: vRead }) }));
    assert.equal(Buffer.compare(Buffer.from(JSON.stringify(bHash)), Buffer.from(JSON.stringify(cHash))), 0);

    // (ii) Claude & Antigravity off-path byte identity
    const fixedNow = () => 1_700_000_000_000;
    const claudeRun = async (_e, a) => a[0] === '--version'
      ? { status: 0, stdout: '2.1.332 (Claude Code)\n' }
      : { status: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' }) };
    const bClaude = await baseClaudeMod.probeClaudeEngine({ env: {}, resolve: () => '/bin/claude', run: claudeRun, now: fixedNow });
    const cClaude = await candClaudeMod.probeClaudeEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'off' }, resolve: () => '/bin/claude', run: claudeRun, now: fixedNow });
    assert.equal(Buffer.compare(Buffer.from(JSON.stringify(bClaude)), Buffer.from(JSON.stringify(cClaude))), 0);

    const agyRun = async (_e, a) => a[0] === '--version'
      ? { status: 0, stdout: '1.5.25\n', stderr: '' }
      : { status: 0, stdout: 'gemini-3-pro\n', stderr: '' };
    const bAgy = await baseAgyMod.probeAntigravityEngine({ env: {}, cwd: tmpDir, resolve: () => '/bin/agy', run: agyRun, now: fixedNow });
    const cAgy = await candAgyMod.probeAntigravityEngine({ env: { EGDESK_PERF_FAST_BRIDGE_BOOT: 'off' }, cwd: tmpDir, resolve: () => '/bin/agy', run: agyRun, now: fixedNow });
    assert.equal(Buffer.compare(Buffer.from(JSON.stringify(bAgy)), Buffer.from(JSON.stringify(cAgy))), 0);

    // (iii) Ontology store + ontologyHealth off-path byte identity
    const dbB = path.join(tmpDir, 'b.sqlite');
    const dbC = path.join(tmpDir, 'c.sqlite');
    const sb = baseStoreMod.openOntologyStore({ dbPath: dbB });
    const sc = withFastBootEnv('off', () => candStoreMod.openOntologyStore({ dbPath: dbC }));
    try {
      const parsedGraph = JSON.parse(BUNDLED_GRAPH_BYTES.toString('utf8'));
      sb.importGraph(parsedGraph, { rawGraphJson: BUNDLED_GRAPH_BYTES });
      sc.importGraph(parsedGraph, { rawGraphJson: BUNDLED_GRAPH_BYTES });
      const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
      const rt = inspectSqliteRuntime();
      const hb = await baseHttpMod.ontologyHealth({ binding, store: sb, runtime: rt });
      const hc = await withFastBootEnvAsync('off', () => candHttpMod.ontologyHealth({ binding, store: sc, runtime: rt }));
      const norm = x => JSON.stringify({ ...x, baseline: { ...x.baseline, import: { ...x.baseline.import, importedAt: 'T' } } });
      assert.equal(Buffer.compare(Buffer.from(norm(hb)), Buffer.from(norm(hc))), 0);
    } finally {
      sb.close();
      sc.close();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
