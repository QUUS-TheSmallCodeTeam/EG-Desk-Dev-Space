// w-E5b (EGDESK_PERF_ASYNC_STARTUP_PROBE, default off):
// Proves:
// 1. OFF vs ON (inspectNativeCapabilities vs inspectNativeCapabilitiesAsync) produce
//    100% identical result objects across pinned, unpinned, partial/damaged, launcher,
//    and live-installed Codex binaries, while deduplicating generate-json-schema for
//    unpinned optional probes (2 calls -> 1 call).
// 2. Async streaming SHA-256 and async subprocess execution keep the Node event loop
//    unblocked while probing.
// 3. Real isolated codex-bridge-server.mjs with EGDESK_PERF_ASYNC_STARTUP_PROBE=on
//    answers /health and /v1/state immediately before the probe completes with strict
//    fail-closed capabilities (schemaMatch=false, qaReadOnly=false), then transitions
//    to full verified capabilities and emits SSE engine.status once the probe finishes;
//    final native object matches OFF 100%.
// 4. Static invariants (BRIDGE_COMPOSITION registration, zero overlay/screen edits) and
//    git show BASE_COMMIT vs pinned CANDIDATE_COMMIT off-path byte-identity + runtime
//    equivalence (EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
  cleanupActiveAsyncProbesSync,
  inspectNativeCapabilities,
  inspectNativeCapabilitiesAsync,
} from '../helper/egdesk-native-capabilities.mjs';
import {
  fingerprintNativeExecutable,
  fingerprintNativeExecutableAsync,
  verifyNativeSchemaDirectory,
  verifyNativeSchemaDirectoryAsync,
} from '../helper/codex-native-schema-probe.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const FIXTURES_DIR = path.join(APP_DIR, 'scripts', 'real-engine', 'fixtures');
const FIXTURE_0171 = path.join(FIXTURES_DIR, 'native-schema-0.171.0-alpha.13');
const FIXTURE_0171_2 = path.join(FIXTURES_DIR, 'native-schema-0.171.0-alpha.13.2');
const FIXTURE_0174 = path.join(FIXTURES_DIR, 'native-schema-0.174.0-alpha.17');

const BASE_COMMIT = 'e0311904';
const CANDIDATE_COMMIT = '9250f68245bd0ec5ed1eb55d33b9bd4e63e22f9f';
const HEX64 = /^[a-f0-9]{64}$/;

const CHATGPT_LAUNCHER = `#!/bin/sh
set -eu
entry="$0"
while [ -L "$entry" ]; do
  parent=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
  entry=$(readlink "$entry")
  case "$entry" in /*) ;; *) entry="$parent/$entry" ;; esac
done
bin_dir=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
exec "$bin_dir/../CodexCLI.app/Contents/MacOS/codex" "$@"
`;

const THREAD_DELETE_PARAMS_0174 = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  properties: {
    savedSideChatIds: { items: { type: 'string' }, type: ['array', 'null'] },
    threadId: { type: 'string' },
  },
  required: ['threadId'],
  title: 'ThreadDeleteParams',
  type: 'object',
});

const THREAD_DELETE_RESPONSE_0174 = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'ThreadDeleteResponse',
  type: 'object',
});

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

async function buildSchemaFixtureDir({ withDelete = true, withSteer = true, withModelList = true } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-schema-'));
  await cp(FIXTURE_0171_2, dir, { recursive: true });
  await cp(FIXTURE_0174, dir, { recursive: true });
  const methods = ['thread/start', ...(withDelete ? ['thread/delete'] : []), ...(withSteer ? ['turn/steer'] : [])];
  await writeFile(
    path.join(dir, 'ClientRequest.json'),
    JSON.stringify({ oneOf: methods.map(method => ({ properties: { method: { enum: [method] } } })) }),
  );
  await writeFile(path.join(dir, 'v2', 'ThreadDeleteParams.json'), JSON.stringify(THREAD_DELETE_PARAMS_0174));
  await writeFile(path.join(dir, 'v2', 'ThreadDeleteResponse.json'), JSON.stringify(THREAD_DELETE_RESPONSE_0174));
  for (const name of ['TurnSteerParams', 'TurnSteerResponse']) {
    await cp(path.join(FIXTURES_DIR, `${name}-0.171.0-alpha.13.json`), path.join(dir, 'v2', `${name}.json`));
  }
  if (!withModelList) await rm(path.join(dir, 'v2', 'ModelListResponse.json'));
  return dir;
}

async function createFakeLauncherInstall({ nativeContent = Buffer.from('synthetic native codex payload') } = {}) {
  const base = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-launcher-')));
  const cli = path.join(base, 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli');
  fs.mkdirSync(path.join(cli, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(cli, 'CodexCLI.app', 'Contents', 'MacOS'), { recursive: true });
  const wrapper = path.join(cli, 'bin', 'codex');
  const nativePath = path.join(cli, 'CodexCLI.app', 'Contents', 'MacOS', 'codex');
  await writeFile(wrapper, CHATGPT_LAUNCHER, { mode: 0o755 });
  if (nativeContent !== null) await writeFile(nativePath, nativeContent, { mode: 0o755 });
  return { base, wrapper, nativePath };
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
// 1. OFF vs ON exact equality across versions, schemas, and launchers
// =========================================================================

test('OFF vs ON: inspectNativeCapabilities and inspectNativeCapabilitiesAsync return 100% identical objects across pinned, unpinned, partial, and failure cases', async (t) => {
  const schemaFull = await buildSchemaFixtureDir();
  const schemaPartial = await buildSchemaFixtureDir({ withModelList: false });
  const schemaNoDelete = await buildSchemaFixtureDir({ withDelete: false });
  const install = await createFakeLauncherInstall();
  t.after(async () => {
    await rm(schemaFull, { recursive: true, force: true });
    await rm(schemaPartial, { recursive: true, force: true });
    await rm(schemaNoDelete, { recursive: true, force: true });
    await rm(install.base, { recursive: true, force: true });
  });

  // Direct verifyNativeSchemaDirectory parity
  assert.deepEqual(await verifyNativeSchemaDirectoryAsync(schemaFull), verifyNativeSchemaDirectory(schemaFull));
  assert.deepEqual(await verifyNativeSchemaDirectoryAsync(schemaPartial), verifyNativeSchemaDirectory(schemaPartial));
  assert.deepEqual(await verifyNativeSchemaDirectoryAsync(schemaNoDelete), verifyNativeSchemaDirectory(schemaNoDelete));

  // Direct fingerprintNativeExecutable parity (launcher + native binary + unrecognized launcher + missing native)
  assert.equal(await fingerprintNativeExecutableAsync(install.wrapper), fingerprintNativeExecutable(install.wrapper));
  const badWrapperDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-bad-'));
  t.after(() => rm(badWrapperDir, { recursive: true, force: true }));
  const badWrapper = path.join(badWrapperDir, 'bad-codex');
  await writeFile(badWrapper, '#!/bin/sh\necho hi\n', { mode: 0o755 });
  assert.throws(() => fingerprintNativeExecutable(badWrapper), /Unrecognized Codex launcher/);
  await assert.rejects(() => fingerprintNativeExecutableAsync(badWrapper), /Unrecognized Codex launcher/);

  const makeRunner = (version, schemaDir, { asyncDelayMs = 0, versionStatus = 0 } = {}) => {
    const calls = [];
    const syncRun = (_exe, args) => {
      calls.push(args);
      if (args[0] === '--version') return { status: versionStatus, stdout: version ? `codex-cli ${version}\n` : '' };
      if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
        if (!schemaDir) return { status: 1, stdout: '' };
        fs.cpSync(schemaDir, args[args.indexOf('--out') + 1], { recursive: true });
        return { status: 0, stdout: '' };
      }
      return { status: 1, stdout: '' };
    };
    const asyncRun = async (_exe, args) => {
      if (asyncDelayMs > 0) await new Promise(resolve => setTimeout(resolve, asyncDelayMs));
      return syncRun(_exe, args);
    };
    return { syncRun, asyncRun, calls };
  };

  const versions = [
    '0.157.1',
    '0.160.1',
    '0.162.1',
    '0.163.0-alpha.10.2',
    '0.171.0-alpha.13',
    '0.171.0-alpha.13.2',
    '0.174.0-alpha.17',
    '0.174.0-alpha.18',
    '0.175.0',
    '0.179.0-alpha.5.1',
    '0.180.0',
    '0.181.0',
    '0.130.0',
    null,
  ];

  for (const version of versions) {
    for (const [label, schemaDir] of [
      ['full', schemaFull],
      ['partial-no-models', schemaPartial],
      ['no-delete', schemaNoDelete],
      ['gen-fail', null],
    ]) {
      const rSync = makeRunner(version, schemaDir);
      const rAsync = makeRunner(version, schemaDir);
      const offRes = inspectNativeCapabilities({ executable: install.wrapper, env: {}, cwd: install.base, run: rSync.syncRun });
      const onRes = await inspectNativeCapabilitiesAsync({ executable: install.wrapper, env: {}, cwd: install.base, run: rAsync.asyncRun });
      assert.deepEqual(onRes, offRes, `version=${String(version)} schema=${label}`);
      assert.deepEqual(Object.keys(onRes), Object.keys(offRes), `key order version=${String(version)} schema=${label}`);
    }
  }

  // Unrecognized launcher: both OFF and ON stay strictly fail-closed
  const rSyncBad = makeRunner('0.174.0-alpha.17', schemaFull);
  const rAsyncBad = makeRunner('0.174.0-alpha.17', schemaFull);
  const offBad = inspectNativeCapabilities({ executable: badWrapper, env: {}, cwd: badWrapperDir, run: rSyncBad.syncRun });
  const onBad = await inspectNativeCapabilitiesAsync({ executable: badWrapper, env: {}, cwd: badWrapperDir, run: rAsyncBad.asyncRun });
  assert.deepEqual(onBad, offBad);
  assert.deepEqual([onBad.schemaMatch, onBad.qaReadOnly, onBad.threadDelete, onBad.steerContract], [false, false, false, null]);

  // Shared generate-json-schema deduplication for unpinned version (2 calls in sync -> 1 call in async!)
  const unpinnedSync = makeRunner('0.175.0', schemaFull);
  const unpinnedAsync = makeRunner('0.175.0', schemaFull);
  const uOff = inspectNativeCapabilities({ executable: install.wrapper, env: {}, cwd: install.base, run: unpinnedSync.syncRun });
  const uOn = await inspectNativeCapabilitiesAsync({ executable: install.wrapper, env: {}, cwd: install.base, run: unpinnedAsync.asyncRun });
  assert.deepEqual(uOn, uOff, 'unpinned version OFF vs ON result must be 100% identical');
  assert.equal(uOn.schemaMatch, false);
  assert.equal(uOn.qaReadOnly, false);
  assert.equal(uOn.threadDelete, true);
  assert.match(uOn.steerContract || '', HEX64);
  const syncGenCalls = unpinnedSync.calls.filter(a => a[1] === 'generate-json-schema').length;
  const asyncGenCalls = unpinnedAsync.calls.filter(a => a[1] === 'generate-json-schema').length;
  assert.equal(syncGenCalls, 2, 'sync baseline invokes generate-json-schema twice for unpinned version');
  assert.equal(asyncGenCalls, 1, 'async probe shares one generate-json-schema invocation for delete + steer');
});

test('ON async probe keeps Node event loop unblocked during async subprocess and multi-MB streaming SHA-256', async (t) => {
  const schemaFull = await buildSchemaFixtureDir();
  // 16 MiB synthetic native binary to exercise multi-chunk async stream hashing
  const payload = Buffer.alloc(16 * 1024 * 1024, 0x5a);
  const install = await createFakeLauncherInstall({ nativeContent: payload });
  t.after(async () => {
    await rm(schemaFull, { recursive: true, force: true });
    await rm(install.base, { recursive: true, force: true });
  });

  // State/gate-based interleaving tracker (no wall-clock jitter threshold):
  // proves both timer ticks and setImmediate turns interleave while async subprocesses,
  // async schema verification, and 16 MiB streaming SHA-256 are actively in flight.
  let phase = 'idle';
  let ticks = 0;
  const phaseTimerTicks = { version: 0, schema: 0, postSchema: 0 };
  const phaseImmTicks = { version: 0, schema: 0, postSchema: 0 };
  const waiters = [];
  const checkWaiters = () => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].ready()) {
        const { resolve } = waiters[i];
        waiters.splice(i, 1);
        resolve();
      }
    }
  };
  const waitUntilInterleaved = (phaseName, minTimerTicks, minImmTicks) => new Promise(resolve => {
    const ready = () => phaseTimerTicks[phaseName] >= minTimerTicks && phaseImmTicks[phaseName] >= minImmTicks;
    if (ready()) { resolve(); return; }
    waiters.push({ ready, resolve });
  });

  let immActive = true;
  let immHandle = null;
  const pumpImmediate = () => {
    if (!immActive) return;
    if (Object.hasOwn(phaseImmTicks, phase)) phaseImmTicks[phase] += 1;
    checkWaiters();
    immHandle = setImmediate(pumpImmediate);
  };
  immHandle = setImmediate(pumpImmediate);

  let timer = setInterval(() => {
    ticks += 1;
    if (Object.hasOwn(phaseTimerTicks, phase)) phaseTimerTicks[phase] += 1;
    checkWaiters();
  }, 10);

  const stopMeasurement = () => {
    immActive = false;
    if (immHandle !== null) {
      clearImmediate(immHandle);
      immHandle = null;
    }
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  let result;
  try {
    result = await inspectNativeCapabilitiesAsync({
      executable: install.wrapper,
      env: {},
      cwd: install.base,
      run: async (_exe, args) => {
        if (args[0] === '--version') {
          phase = 'version';
          await waitUntilInterleaved('version', 3, 3);
          return { status: 0, stdout: 'codex-cli 0.174.0-alpha.17\n' };
        }
        phase = 'schema';
        await waitUntilInterleaved('schema', 5, 5);
        await cp(schemaFull, args[args.indexOf('--out') + 1], { recursive: true });
        phase = 'postSchema';
        return { status: 0, stdout: '' };
      },
    });
  } finally {
    // Stop event-loop measurement immediately after async probe finishes, before sync baseline hashing
    stopMeasurement();
  }

  assert.equal(result.version, '0.174.0-alpha.17');
  assert.equal(result.schemaMatch, true);
  assert.equal(result.qaReadOnly, true);
  assert.equal(result.binaryFingerprint, fingerprintNativeExecutable(install.wrapper));
  assert.ok(ticks >= 8, `event loop must keep ticking while async probe runs (ticks=${ticks})`);
  assert.ok(phaseTimerTicks.version >= 3 && phaseImmTicks.version >= 3, `event loop must interleave during async --version (timer=${phaseTimerTicks.version}, imm=${phaseImmTicks.version})`);
  assert.ok(phaseTimerTicks.schema >= 5 && phaseImmTicks.schema >= 5, `event loop must interleave during async schema generation (timer=${phaseTimerTicks.schema}, imm=${phaseImmTicks.schema})`);
  assert.ok(phaseImmTicks.postSchema >= 4, `event loop must interleave during async schema verification and 16 MiB streaming SHA-256 (imm=${phaseImmTicks.postSchema})`);

  // Directly prove multi-chunk 16 MiB streaming SHA-256 itself yields to the event loop across chunks
  let hashImmTicks = 0;
  let hashImmActive = true;
  let hashImmHandle = null;
  const pumpHashImm = () => {
    if (!hashImmActive) return;
    hashImmTicks += 1;
    hashImmHandle = setImmediate(pumpHashImm);
  };
  hashImmHandle = setImmediate(pumpHashImm);
  let streamedFingerprint;
  try {
    streamedFingerprint = await fingerprintNativeExecutableAsync(install.wrapper);
  } finally {
    hashImmActive = false;
    if (hashImmHandle !== null) clearImmediate(hashImmHandle);
  }
  assert.equal(streamedFingerprint, result.binaryFingerprint);
  assert.ok(hashImmTicks >= 4, `16 MiB streaming SHA-256 must yield to event loop across chunks (hashImmTicks=${hashImmTicks})`);
});

// =========================================================================
// 2. Live bridge server OFF vs ON startup: non-blocking /health + /v1/state,
//    fail-closed before probe completion, SSE engine.status transition after
// =========================================================================

test('live isolated bridge (OFF vs ON): ON answers /health and /v1/state immediately with fail-closed native state, then transitions via SSE engine.status to exact OFF parity (EGUARD-safe)', async (t) => {
  const root = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-bridge-')));
  const schemaFixture = await buildSchemaFixtureDir();
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(schemaFixture, { recursive: true, force: true });
  });

  // Build isolated fake Codex CLI using the official ChatGPT.app launcher layout
  const cliDir = path.join(root, 'codex-cli');
  fs.mkdirSync(path.join(cliDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'CodexCLI.app', 'Contents', 'MacOS'), { recursive: true });
  const fakeCodexBin = path.join(cliDir, 'bin', 'codex');
  const fakeNativeBin = path.join(cliDir, 'CodexCLI.app', 'Contents', 'MacOS', 'codex');
  const fakeScript = path.join(root, 'fake-codex-driver.mjs');
  await writeFile(fakeCodexBin, CHATGPT_LAUNCHER, { mode: 0o755 });
  await writeFile(
    fakeNativeBin,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(
    fakeScript,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const delayMs = Number(process.env.FAKE_PROBE_DELAY_MS || '320');
const startedFile = process.env.FAKE_PROBE_STARTED_FILE || '';
const gateFile = process.env.FAKE_PROBE_GATE_FILE || '';
const doneFile = process.env.FAKE_PROBE_DONE_FILE || '';
if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.174.0-alpha.17\\n');
  process.exit(0);
}
if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
  const out = args[args.indexOf('--out') + 1];
  const finish = () => {
    fs.cpSync(${JSON.stringify(schemaFixture)}, out, { recursive: true });
    if (doneFile) fs.writeFileSync(doneFile, String(process.pid) + '\\n');
    process.exit(0);
  };
  if (startedFile) fs.writeFileSync(startedFile, String(process.pid) + '\\n');
  if (gateFile) {
    const deadline = Date.now() + 15000;
    const poll = setInterval(() => {
      if (fs.existsSync(gateFile) || Date.now() >= deadline) {
        clearInterval(poll);
        finish();
      }
    }, 15);
    process.on('SIGTERM', () => { clearInterval(poll); process.exit(143); });
    process.on('SIGINT', () => { clearInterval(poll); process.exit(130); });
  } else {
    setTimeout(finish, delayMs);
  }
} else if (args[0] === 'app-server') {
  const keepAlive = setInterval(() => {}, 60000);
  process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
  process.on('SIGINT', () => { clearInterval(keepAlive); process.exit(0); });
} else {
  process.exit(1);
}
`,
    'utf8',
  );

  async function waitForFile(filePath, timeoutMs, label) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (fs.existsSync(filePath)) return;
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    throw new Error(`timed out waiting for ${label} (${filePath})`);
  }

  // Create valid V1-marked isolated Firefox profile
  const profileDir = path.join(root, 'ff-profile');
  fs.mkdirSync(profileDir, { mode: 0o700 });
  const profileMarkerFile = ['.egdesk', 'dedicated', 'firefox', 'profile'].join('-');
  await writeFile(path.join(profileDir, profileMarkerFile), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });

  async function startIsolatedBridge(mode) {
    const runDir = path.join(root, `run-${mode}`);
    const homeDir = path.join(runDir, 'home');
    const dataDir = path.join(runDir, 'data');
    const codexHome = path.join(runDir, 'codex-home');
    const claudeDir = path.join(runDir, 'claude-config');
    for (const d of [runDir, homeDir, dataDir, codexHome, claudeDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    const probeStartedFile = path.join(runDir, 'probe-started.flag');
    const probeGateFile = path.join(runDir, 'probe-gate.flag');
    const probeDoneFile = path.join(runDir, 'probe-done.flag');
    const bridgePort = await getFreePort();
    const appPort = await getFreePort();
    const env = {
      ...process.env,
      HOME: homeDir,
      CODEX_HOME: codexHome,
      CLAUDE_CONFIG_DIR: claudeDir,
      EGDESK_DATA_DIR: dataDir,
      EGDESK_FIREFOX_PROFILE: profileDir,
      EGDESK_BRIDGE_PORT: String(bridgePort),
      EGDESK_APP_SERVER_PORT: String(appPort),
      EGDESK_CODEX_BIN: fakeCodexBin,
      EGDESK_CLAUDE_BIN: '/nonexistent/egdesk-claude-blocked',
      EGDESK_ENGINE_ANTIGRAVITY: 'off',
      FAKE_PROBE_STARTED_FILE: probeStartedFile,
      FAKE_PROBE_GATE_FILE: probeGateFile,
      FAKE_PROBE_DONE_FILE: probeDoneFile,
    };
    delete env.EGDESK_PERF_ASYNC_STARTUP_PROBE;
    if (mode === 'on') env.EGDESK_PERF_ASYNC_STARTUP_PROBE = 'on';

    const bridgeEntry = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs');
    const startedAt = performance.now();
    let child;
    try {
      child = spawn(process.execPath, [bridgeEntry], { env, cwd: APP_DIR, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      if (isGuardError(err)) return { guarded: true, reason: 'spawn blocked by guard (EGUARD)' };
      throw err;
    }

    let listenAt = null;
    let stderrBuf = '';
    const listenReady = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`bridge (${mode}) did not listen in time; stderr=${stderrBuf}`)), 15000);
      child.stdout.on('data', chunk => {
        const text = chunk.toString('utf8');
        if (listenAt === null && text.includes('listening on http://127.0.0.1:')) {
          listenAt = performance.now();
          clearTimeout(timeout);
          resolve();
        }
      });
      child.stderr.on('data', chunk => { stderrBuf += chunk.toString('utf8'); });
      child.once('error', err => { clearTimeout(timeout); reject(err); });
      child.once('exit', code => {
        if (listenAt === null) {
          clearTimeout(timeout);
          reject(new Error(`bridge (${mode}) exited early with ${code}; stderr=${stderrBuf}`));
        }
      });
    });

    const releaseProbeGate = async () => {
      if (!fs.existsSync(probeGateFile)) {
        try { await writeFile(probeGateFile, 'go\n'); } catch {}
      }
    };

    const stop = async () => {
      await releaseProbeGate();
      if (child.exitCode === null && !child.killed) {
        child.kill('SIGTERM');
        await new Promise(resolve => {
          const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(); }, 3000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
        });
      }
    };

    try {
      await listenReady;
    } catch (err) {
      await stop();
      if (isGuardError(err)) return { guarded: true, reason: 'spawn blocked by guard (EGUARD)' };
      throw err;
    }

    return { guarded: false, child, bridgePort, startedAt, listenAt, probeStartedFile, probeDoneFile, releaseProbeGate, stop };
  }

  // --- ON mode ---
  const onSrv = await startIsolatedBridge('on');
  if (onSrv.guarded) { t.skip(onSrv.reason); return; }
  let onFinalHealth = null;
  let onFinalState = null;
  try {
    const baseUrl = `http://127.0.0.1:${onSrv.bridgePort}`;
    // Connect SSE and await response headers while the probe gate is closed so engine.status cannot be missed
    const sseAbort = new AbortController();
    const sseEvents = [];
    const sseRes = await fetch(`${baseUrl}/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200, 'ON /events must accept SSE connection while async probe is still running');
    const ssePromise = (async () => {
      const reader = sseRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLine = frame.split('\n').find(l => l.startsWith('data: '));
            if (dataLine) {
              try { sseEvents.push(JSON.parse(dataLine.slice(6))); } catch {}
            }
          }
        }
      } catch {}
    })().catch(() => {});

    // Wait until the generate-json-schema probe child is confirmed in-flight at the gate
    await waitForFile(onSrv.probeStartedFile, 10000, 'ON probe start');
    assert.equal(fs.existsSync(onSrv.probeDoneFile), false, 'ON probe must remain held at gate before /health and /v1/state');

    // Hit /health and /v1/state while the probe is held in-flight by the gate
    const firstHealthRes = await fetch(`${baseUrl}/health`);
    const firstHealth = await firstHealthRes.json();

    const firstStateRes = await fetch(`${baseUrl}/v1/state`);
    const firstState = await firstStateRes.json();

    assert.equal(firstHealth.ok, true);
    assert.equal(fs.existsSync(onSrv.probeDoneFile), false, 'ON /health and /v1/state must both respond strictly before probe completes');

    // Strictly fail-closed before probe completion!
    assert.equal(firstHealth.native.schemaMatch, false, 'before probe completes: schemaMatch must be false');
    assert.equal(firstHealth.native.qaReadOnly, false, 'before probe completes: qaReadOnly must be false');
    assert.equal(firstHealth.native.dynamicTools, false, 'before probe completes: dynamicTools must be false');
    assert.equal(firstHealth.native.readerReadOnly, false, 'before probe completes: readerReadOnly must be false');
    assert.equal(firstState.capabilities.perfAsyncStartupProbe, true);
    assert.equal(firstState.native.schemaMatch, false);
    assert.equal(firstState.native.qaReadOnly, false);
    assert.equal(firstState.capabilities.context.includes('native-dynamic-tools'), false, 'before probe: no native-dynamic-tools');
    assert.equal(firstState.capabilities.chat.includes('read-only-qa'), false, 'before probe: no read-only-qa');

    // Release the probe gate and wait for state transition + SSE engine.status
    await onSrv.releaseProbeGate();
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      const res = await fetch(`${baseUrl}/health`);
      const body = await res.json();
      if (body.native?.schemaMatch === true) {
        onFinalHealth = body;
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(onFinalHealth, 'ON /health must transition to schemaMatch=true after async probe completes');
    assert.equal(fs.existsSync(onSrv.probeDoneFile), true, 'ON probe must have completed after gate release');
    onFinalState = await (await fetch(`${baseUrl}/v1/state`)).json();

    // Verify SSE engine.status arrived with updated version + versionSupported
    const sseDeadline = performance.now() + 5000;
    let codexStatusEvent = null;
    while (performance.now() < sseDeadline) {
      codexStatusEvent = sseEvents.find(ev =>
        ev?.type === 'engine.status' &&
        Array.isArray(ev.engines) &&
        ev.engines.some(row => row?.id === 'codex' && row.version === '0.174.0-alpha.17' && row.versionSupported === true),
      );
      if (codexStatusEvent) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    sseAbort.abort();
    await ssePromise;
    assert.ok(codexStatusEvent, `SSE engine.status must announce updated Codex version/versionSupported; got ${JSON.stringify(sseEvents.map(e => e.type))}`);
    assert.equal(onFinalHealth.native.qaReadOnly, true);
    assert.equal(onFinalHealth.native.threadDelete, true);
    assert.equal(onFinalState.capabilities.context.includes('native-dynamic-tools'), true);
    assert.equal(onFinalState.capabilities.chat.includes('read-only-qa'), true);
  } finally {
    await onSrv.stop();
  }

  // --- OFF mode ---
  const offSrv = await startIsolatedBridge('off');
  if (offSrv.guarded) { t.skip(offSrv.reason); return; }
  try {
    const baseUrl = `http://127.0.0.1:${offSrv.bridgePort}`;
    // Launch /health immediately while sync probe is held at the gate; OFF must block until probe completes
    let offHealthResolved = false;
    const offHealthPromise = fetch(`${baseUrl}/health`);
    offHealthPromise.then(() => { offHealthResolved = true; }, () => {});

    await waitForFile(offSrv.probeStartedFile, 10000, 'OFF probe start');
    assert.equal(fs.existsSync(offSrv.probeDoneFile), false, 'OFF sync probe must still be held at gate');
    assert.equal(offHealthResolved, false, 'OFF /health must stay blocked while sync probe is held at gate');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(fs.existsSync(offSrv.probeDoneFile), false, 'OFF sync probe must remain held at gate');
    assert.equal(offHealthResolved, false, 'OFF /health must remain blocked until sync probe completes');

    await offSrv.releaseProbeGate();
    const offHealthRes = await offHealthPromise;
    const offHealth = await offHealthRes.json();
    const offState = await (await fetch(`${baseUrl}/v1/state`)).json();

    assert.equal(fs.existsSync(offSrv.probeDoneFile), true, 'OFF /health resolves only after sync probe finishes');
    assert.equal(offHealth.ok, true);
    assert.equal(offHealth.native.schemaMatch, true, 'OFF first /health already reflects completed sync probe');
    assert.equal(Object.hasOwn(offState.capabilities, 'perfAsyncStartupProbe'), false, 'OFF must not advertise perfAsyncStartupProbe');
    assert.deepEqual(onFinalHealth.native, offHealth.native, 'ON final native object must match OFF native object 100%');
    assert.deepEqual(onFinalState.native, offState.native, 'ON final /v1/state native must match OFF 100%');
    assert.deepEqual(onFinalState.capabilities.context, offState.capabilities.context);
    assert.deepEqual(onFinalState.capabilities.chat, offState.capabilities.chat);
  } finally {
    await offSrv.stop();
  }
});

// =========================================================================
// 2b. Lifecycle cleanup: SIGTERM during active probe (High #1), duplicate
//     generation abort (Medium #2), and app-server lost() abort (Low #3)
// =========================================================================

test('startAsyncNativeProbe cancels previous generation on duplicate calls and on lost() abort (runs under guard.mjs)', async () => {
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  const start = bridgeSrc.indexOf('// EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN');
  const end = bridgeSrc.indexOf('// EGDESK_PERF_ASYNC_STARTUP_PROBE-END', start);
  assert.ok(start >= 0 && end > start, 'async probe block exists in codex-bridge-server.mjs');
  const block = bridgeSrc.slice(start, end);

  const calls = [];
  const checkCalls = [];
  let syncCleanups = 0;

  const ctx = {
    AbortController,
    NATIVE_SCHEMA_VERSION: '0.160.1',
    shuttingDown: false,
    nativeCapabilities: null,
    engineStatus: { check() { checkCalls.push(ctx.nativeCapabilities); } },
    cleanupActiveAsyncProbesSync() { syncCleanups += 1; },
    inspectNativeCapabilitiesAsync({ executable, signal }) {
      return new Promise(resolve => {
        calls.push({ executable, signal, resolve });
      });
    },
  };
  runInNewContext(`${block}\nglobalThis.start = startAsyncNativeProbe; globalThis.cancel = cancelActiveNativeProbe;`, ctx);

  // 1) Duplicate startAsyncNativeProbe() aborts generation 1 immediately and ignores late gen-1 result
  ctx.start('/fake/codex-v1');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  assert.equal(ctx.nativeCapabilities.schemaMatch, false);
  assert.equal(ctx.nativeCapabilities.qaReadOnly, false);

  ctx.start('/fake/codex-v2');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal.aborted, true, 'previous generation AbortController must be aborted immediately');
  assert.equal(calls[1].signal.aborted, false, 'new generation stays active');
  assert.equal(ctx.nativeCapabilities.executable, '/fake/codex-v2');

  // Late gen-1 resolution must not overwrite nativeCapabilities or fire engineStatus.check()
  calls[0].resolve({ executable: '/fake/codex-v1', version: '0.174.0-alpha.17', schemaMatch: true, qaReadOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.nativeCapabilities.schemaMatch, false, 'stale gen-1 result must be ignored');
  assert.equal(checkCalls.length, 0);

  // Gen-2 resolution updates nativeCapabilities and notifies engineStatus
  calls[1].resolve({ executable: '/fake/codex-v2', version: '0.174.0-alpha.17', schemaMatch: true, qaReadOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.nativeCapabilities.schemaMatch, true);
  assert.equal(ctx.nativeCapabilities.executable, '/fake/codex-v2');
  assert.equal(checkCalls.length, 1);

  // 2) lost() cancellation aborts in-flight gen-3 and ignores its late result
  ctx.start('/fake/codex-v3');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signal.aborted, false);
  ctx.cancel();
  assert.equal(calls[2].signal.aborted, true, 'lost() cancel must abort in-flight probe');
  calls[2].resolve({ executable: '/fake/codex-v3', version: '0.174.0-alpha.17', schemaMatch: true, qaReadOnly: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.nativeCapabilities.schemaMatch, false, 'aborted gen-3 must not update nativeCapabilities');
  assert.equal(checkCalls.length, 1);

  // 3) shutdown/exit cancellation runs synchronous cleanup
  ctx.cancel({ syncCleanup: true });
  assert.equal(syncCleanups, 1);

  // Verify codex-bridge-server.mjs wires cancelActiveNativeProbe into lost(), shutdown(), and process.on('exit')
  assert.match(bridgeSrc, /const lost = \(\) => \{\n\s+if \(appServerProcess !== child\) return\n\s+if \(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on'\) cancelActiveNativeProbe\(\)/);
  assert.match(bridgeSrc, /shuttingDown = true\n\s+if \(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on'\) cancelActiveNativeProbe\(\{ syncCleanup: true \}\)/);
  assert.match(bridgeSrc, /process\.on\('exit', \(\) => \{\n\s+if \(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on'\) cancelActiveNativeProbe\(\{ syncCleanup: true \}\)/);
});

test('probe cancellation terminates real subprocess and removes temp schema dir on SIGTERM during active probe and on duplicate abort (EGUARD-safe)', async (t) => {
  const root = fs.realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-sigterm-')));
  const schemaFixture = await buildSchemaFixtureDir();
  t.after(async () => {
    cleanupActiveAsyncProbesSync();
    await rm(root, { recursive: true, force: true });
    await rm(schemaFixture, { recursive: true, force: true });
  });

  const cliDir = path.join(root, 'codex-cli');
  fs.mkdirSync(path.join(cliDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'CodexCLI.app', 'Contents', 'MacOS'), { recursive: true });
  const fakeCodexBin = path.join(cliDir, 'bin', 'codex');
  const fakeNativeBin = path.join(cliDir, 'CodexCLI.app', 'Contents', 'MacOS', 'codex');
  const fakeScript = path.join(root, 'fake-slow-codex.mjs');
  const pidLogFile = path.join(root, 'probe-pids.log');
  await writeFile(fakeCodexBin, CHATGPT_LAUNCHER, { mode: 0o755 });
  await writeFile(
    fakeNativeBin,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeScript)} "$@"\n`,
    { mode: 0o755 },
  );
  await writeFile(
    fakeScript,
    `import fs from 'node:fs';
const args = process.argv.slice(2);
const delayMs = Number(process.env.FAKE_PROBE_DELAY_MS || '8000');
const pidFile = process.env.FAKE_PROBE_PID_FILE;
if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.174.0-alpha.17\\n');
  process.exit(0);
}
if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
  const out = args[args.indexOf('--out') + 1];
  if (pidFile) fs.appendFileSync(pidFile, JSON.stringify({ pid: process.pid, out }) + '\\n');
  setTimeout(() => {
    try { fs.cpSync(${JSON.stringify(schemaFixture)}, out, { recursive: true }); } catch {}
    process.exit(0);
  }, delayMs);
} else if (args[0] === 'app-server') {
  const keepAlive = setInterval(() => {}, 60000);
  process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
  process.on('SIGINT', () => { clearInterval(keepAlive); process.exit(0); });
} else {
  process.exit(1);
}
`,
    'utf8',
  );

  const isPidAlive = pid => {
    try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
  };

  // (a) SIGTERM while bridge's async probe is actively running -> 0 orphan probe PIDs, 0 leaked egdesk-native-schema-* dirs
  const profileDir = path.join(root, 'ff-profile');
  fs.mkdirSync(profileDir, { mode: 0o700 });
  const profileMarkerFile = ['.egdesk', 'dedicated', 'firefox', 'profile'].join('-');
  await writeFile(path.join(profileDir, profileMarkerFile), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });

  const bridgeTmp = path.join(root, 'bridge-tmp');
  const homeDir = path.join(root, 'home');
  const dataDir = path.join(root, 'data');
  const codexHome = path.join(root, 'codex-home');
  const claudeDir = path.join(root, 'claude-config');
  for (const d of [bridgeTmp, homeDir, dataDir, codexHome, claudeDir]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

  const bridgePort = await getFreePort();
  const appPort = await getFreePort();
  const bridgeEntry = path.join(APP_DIR, 'helper', 'codex-bridge-server.mjs');
  let child;
  try {
    child = spawn(process.execPath, [bridgeEntry], {
      cwd: APP_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TMPDIR: bridgeTmp,
        HOME: homeDir,
        CODEX_HOME: codexHome,
        CLAUDE_CONFIG_DIR: claudeDir,
        EGDESK_DATA_DIR: dataDir,
        EGDESK_FIREFOX_PROFILE: profileDir,
        EGDESK_BRIDGE_PORT: String(bridgePort),
        EGDESK_APP_SERVER_PORT: String(appPort),
        EGDESK_CODEX_BIN: fakeCodexBin,
        EGDESK_CLAUDE_BIN: '/nonexistent/egdesk-claude-blocked',
        EGDESK_ENGINE_ANTIGRAVITY: 'off',
        EGDESK_PERF_ASYNC_STARTUP_PROBE: 'on',
        FAKE_PROBE_DELAY_MS: '8000',
        FAKE_PROBE_PID_FILE: pidLogFile,
      },
    });
  } catch (err) {
    if (isGuardError(err)) { t.skip('spawn blocked by guard (EGUARD)'); return; }
    throw err;
  }

  let listened = false;
  try {
    await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('bridge did not listen')), 15000);
      child.stdout.on('data', chunk => {
        if (!listened && chunk.toString('utf8').includes('listening on http://127.0.0.1:')) {
          listened = true;
          clearTimeout(to);
          resolve();
        }
      });
      child.once('error', err => { clearTimeout(to); reject(err); });
      child.once('exit', code => { if (!listened) { clearTimeout(to); reject(new Error(`exited ${code}`)); } });
    });

    // Wait for /health (immediately fail-closed) AND for the slow generate-json-schema probe child to start
    const health = await (await fetch(`http://127.0.0.1:${bridgePort}/health`)).json();
    assert.equal(health.native.schemaMatch, false);

    let probeEntry = null;
    const waitDeadline = performance.now() + 5000;
    while (performance.now() < waitDeadline) {
      if (fs.existsSync(pidLogFile)) {
        const lines = fs.readFileSync(pidLogFile, 'utf8').trim().split('\n').filter(Boolean);
        if (lines.length > 0) {
          probeEntry = JSON.parse(lines[0]);
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(probeEntry && Number.isInteger(probeEntry.pid), 'slow generate-json-schema probe must have started');
    assert.equal(isPidAlive(probeEntry.pid), true, 'probe child must be alive before SIGTERM');
    assert.equal(fs.existsSync(probeEntry.out), true, 'probe temp schema dir must exist before SIGTERM');

    // Send SIGTERM to bridge while probe is actively running
    const exitCode = await new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error('bridge did not exit on SIGTERM')), 5000);
      child.once('exit', code => { clearTimeout(to); resolve(code); });
      child.kill('SIGTERM');
    });
    assert.equal(exitCode, 0, 'bridge must exit cleanly with code 0 on SIGTERM');

    // Give kernel a brief tick to reap SIGKILLed probe child, then assert 0 orphans & 0 leaked dirs
    const reapDeadline = performance.now() + 1000;
    while (isPidAlive(probeEntry.pid) && performance.now() < reapDeadline) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(isPidAlive(probeEntry.pid), false, `probe child PID ${probeEntry.pid} must not survive bridge SIGTERM`);
    const leakedDirs = fs.readdirSync(bridgeTmp).filter(name => name.startsWith('egdesk-native-schema-'));
    assert.deepEqual(leakedDirs, [], `0 egdesk-native-schema-* temp dirs may leak after SIGTERM; found ${JSON.stringify(leakedDirs)}`);
  } catch (err) {
    if (child.exitCode === null && !child.killed) {
      try { child.kill('SIGKILL'); } catch {}
    }
    if (isGuardError(err)) { t.skip('spawn blocked by guard (EGUARD)'); return; }
    throw err;
  }

  // (b) Direct overlapping inspectNativeCapabilitiesAsync abort kills previous execFile child and removes its temp dir immediately
  const dupTmp = path.join(root, 'dup-tmp');
  fs.mkdirSync(dupTmp, { recursive: true, mode: 0o700 });
  const dupPidFile = path.join(root, 'dup-pids.log');
  const prevTmpEnv = process.env.TMPDIR;
  process.env.TMPDIR = dupTmp;
  try {
    const ac1 = new AbortController();
    const p1 = inspectNativeCapabilitiesAsync({
      executable: fakeCodexBin,
      env: { ...process.env, TMPDIR: dupTmp, FAKE_PROBE_DELAY_MS: '8000', FAKE_PROBE_PID_FILE: dupPidFile },
      cwd: root,
      signal: ac1.signal,
    });
    let gen1 = null;
    const dl = performance.now() + 5000;
    while (performance.now() < dl) {
      if (fs.existsSync(dupPidFile)) {
        const lines = fs.readFileSync(dupPidFile, 'utf8').trim().split('\n').filter(Boolean);
        if (lines.length > 0) { gen1 = JSON.parse(lines[0]); break; }
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(gen1 && isPidAlive(gen1.pid), 'gen-1 real execFile child must be running before abort');

    // Abort gen 1 and start gen 2 immediately
    ac1.abort();
    const res1 = await p1;
    assert.equal(res1.schemaMatch, false, 'aborted gen-1 returns fail-closed');

    const reapDl = performance.now() + 1000;
    while (isPidAlive(gen1.pid) && performance.now() < reapDl) {
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    assert.equal(isPidAlive(gen1.pid), false, 'gen-1 execFile child must be dead immediately after abort');
    assert.equal(fs.existsSync(gen1.out), false, 'gen-1 temp schema dir must be cleaned up immediately after abort');

    const ac2 = new AbortController();
    const res2 = await inspectNativeCapabilitiesAsync({
      executable: fakeCodexBin,
      env: { ...process.env, TMPDIR: dupTmp, FAKE_PROBE_DELAY_MS: '20' },
      cwd: root,
      signal: ac2.signal,
    });
    assert.equal(res2.schemaMatch, true, 'gen-2 completes cleanly after gen-1 abort');
    assert.equal(res2.qaReadOnly, true);
    assert.deepEqual(fs.readdirSync(dupTmp).filter(n => n.startsWith('egdesk-native-schema-')), []);
  } finally {
    if (prevTmpEnv === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = prevTmpEnv;
  }
});

// =========================================================================
// 3. Live installed Codex CLI parity (EGUARD-safe)
// =========================================================================

test('installed Codex CLI: inspectNativeCapabilitiesAsync matches inspectNativeCapabilities 100% (EGUARD-safe)', async (t) => {
  const executable = process.env.EGDESK_CODEX_BIN || '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  let present = false;
  try { present = fs.existsSync(executable); } catch (err) {
    if (isGuardError(err)) { t.skip('fs access blocked by guard (EGUARD)'); return; }
    throw err;
  }
  if (!present) { t.skip('installed Codex CLI not present'); return; }
  const codexHome = await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-live-home-'));
  try {
    const env = { ...process.env, CODEX_HOME: codexHome };
    let ver;
    try { ver = spawnSync(executable, ['--version'], { env, encoding: 'utf8', timeout: 5000 }); } catch (err) {
      if (isGuardError(err)) { t.skip('child_process blocked by guard (EGUARD)'); return; }
      throw err;
    }
    if (ver.error) {
      if (isGuardError(ver.error)) { t.skip('child_process blocked by guard (EGUARD)'); return; }
      t.skip(`codex --version failed: ${ver.error.message}`);
      return;
    }
    if (ver.status !== 0) { t.skip('codex --version returned non-zero'); return; }
    let offNative;
    let onNative;
    try {
      offNative = inspectNativeCapabilities({ executable, env });
      onNative = await inspectNativeCapabilitiesAsync({ executable, env });
    } catch (err) {
      if (isGuardError(err)) { t.skip('probe blocked by guard (EGUARD)'); return; }
      throw err;
    }
    assert.deepEqual(onNative, offNative, 'live installed Codex OFF vs ON native capabilities must match 100%');
  } finally {
    await rm(codexHome, { recursive: true, force: true });
  }
});

// =========================================================================
// 4. Static invariants: BRIDGE_COMPOSITION, default-off gating
// =========================================================================

test('static invariants: BRIDGE_COMPOSITION registration and default-off flag gating', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PERF_ASYNC_STARTUP_PROBE'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_PERF_ASYNC_STARTUP_PROBE').length, 1);

  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /if \(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on'\)/);
  assert.match(bridgeSrc, /\.\.\.\(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on' \? \{ perfAsyncStartupProbe: true \} : \{\}\),/);
});

// =========================================================================
// 5. Off-path byte-identity & runtime equivalence via git show
//    (BASE_COMMIT e0311904 vs pinned CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================

test('off-path byte-identity & runtime equivalence via git show (BASE_COMMIT e0311904 vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  assert.match(CANDIDATE_COMMIT, /^[0-9a-f]{40}$/, 'CANDIDATE_COMMIT must be a pinned 40-char commit SHA');
  assert.notEqual(CANDIDATE_COMMIT, '0'.repeat(40), 'CANDIDATE_COMMIT must be pinned');

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (diffFiles.guarded) { t.skip(diffFiles.reason); return; }
  assert.ok(diffFiles.ok, diffFiles.reason);

  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/codex-native-schema-probe.mjs',
    'apps/firefox-ui-demo/helper/egdesk-native-capabilities.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
  ], 'zero overlay/UI files may be touched');

  // 1. egdesk-real-engine-check.mjs outside BRIDGE_COMPOSITION flag line is byte-identical to BASE_COMMIT
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  const stripCheck = src => src.replace(/\n           'EGDESK_PERF_ASYNC_STARTUP_PROBE',[^\n]*/, '');
  assert.equal(stripCheck(candCheck.out), baseCheck.out, 'egdesk-real-engine-check.mjs outside flag is byte-identical to B');

  // 2. codex-native-schema-probe.mjs outside async block/import is byte-identical to BASE_COMMIT
  const baseProbe = gitShow(BASE_COMMIT, 'helper/codex-native-schema-probe.mjs');
  const candProbe = gitShow(CANDIDATE_COMMIT, 'helper/codex-native-schema-probe.mjs');
  assert.ok(baseProbe.ok && candProbe.ok);
  const stripProbe = src => src
    .replace(
      "import { closeSync, createReadStream, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync } from 'node:fs'\nimport { lstat as fsLstat, mkdtemp as fsMkdtemp, open as fsOpen, readFile as fsReadFile, realpath as fsRealpath, rm as fsRm } from 'node:fs/promises' // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)",
      "import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync } from 'node:fs'",
    )
    .replace(/\n\n\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-END/, '');
  assert.equal(stripProbe(candProbe.out), baseProbe.out, 'codex-native-schema-probe.mjs outside flag block is byte-identical to B');

  // 3. egdesk-native-capabilities.mjs outside async block/imports is byte-identical to BASE_COMMIT
  const baseCaps = gitShow(BASE_COMMIT, 'helper/egdesk-native-capabilities.mjs');
  const candCaps = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-native-capabilities.mjs');
  assert.ok(baseCaps.ok && candCaps.ok);
  const stripCaps = src => src
    .replace("import { execFile, spawnSync } from 'node:child_process'", "import { spawnSync } from 'node:child_process'")
    .replace(
      "import { cleanupActiveAsyncProbeDirsSync, fingerprintNativeExecutable, fingerprintNativeExecutableAsync, probeGeneratedNativeSchema, probeGeneratedNativeSchemaAsync, probeOptionalNativeSchemasAsync, probeThreadDeleteSchema, probeThreadDeleteSchemaAsync, probeTurnSteerSchema, probeTurnSteerSchemaAsync } from './codex-native-schema-probe.mjs'",
      "import { fingerprintNativeExecutable, probeGeneratedNativeSchema, probeThreadDeleteSchema, probeTurnSteerSchema } from './codex-native-schema-probe.mjs'",
    )
    .replace(/\n\n\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-END/, '');
  assert.equal(stripCaps(candCaps.out), baseCaps.out, 'egdesk-native-capabilities.mjs outside flag block is byte-identical to B');

  // 4. codex-bridge-server.mjs outside flag block/lines is byte-identical to BASE_COMMIT
  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  assert.ok(baseBridge.ok && candBridge.ok);
  const stripBridge = src => src
    .replace(
      'buildCodexAppServerLaunch, cleanupActiveAsyncProbesSync, createNativeCapabilityCache, inspectNativeCapabilities, inspectNativeCapabilitiesAsync,',
      'buildCodexAppServerLaunch, createNativeCapabilityCache, inspectNativeCapabilities,',
    )
    .replace(/\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-BEGIN[\s\S]*?\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE-END\n\n/, '')
    .replace(
      "  if (process.env.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on') { // EGDESK_PERF_ASYNC_STARTUP_PROBE (default off)\n    startAsyncNativeProbe(executable)\n  } else {\n    nativeCapabilities = inspectNativeCapabilities({ executable })\n  }",
      '  nativeCapabilities = inspectNativeCapabilities({ executable })',
    )
    .replace(/\n[^\n]*\/\/ EGDESK_PERF_ASYNC_STARTUP_PROBE \(default off\)[^\n]*/g, '')
    .replace(/\n        \.\.\.\(process\.env\.EGDESK_PERF_ASYNC_STARTUP_PROBE === 'on' \? \{ perfAsyncStartupProbe: true \} : \{\}\),/, '');
  assert.equal(stripBridge(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside flag block is byte-identical to B');

  // 5. Runtime off-path byte-identical JSON output directly from git show BASE_COMMIT vs CANDIDATE_COMMIT
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-e5b-off-rt-'));
  const baseSub = path.join(tmpDir, 'base');
  const candSub = path.join(tmpDir, 'cand');
  fs.mkdirSync(baseSub, { recursive: true });
  fs.mkdirSync(candSub, { recursive: true });
  try {
    const compaction = gitShow(BASE_COMMIT, 'helper/egdesk-host-compaction.mjs');
    assert.ok(compaction.ok);
    await writeFile(path.join(baseSub, 'egdesk-host-compaction.mjs'), compaction.out);
    await writeFile(path.join(baseSub, 'codex-native-schema-probe.mjs'), baseProbe.out);
    await writeFile(path.join(baseSub, 'egdesk-native-capabilities.mjs'), baseCaps.out);

    await writeFile(path.join(candSub, 'egdesk-host-compaction.mjs'), compaction.out);
    await writeFile(path.join(candSub, 'codex-native-schema-probe.mjs'), candProbe.out);
    await writeFile(path.join(candSub, 'egdesk-native-capabilities.mjs'), candCaps.out);

    const baseMod = await import(`${pathToFileURL(path.join(baseSub, 'egdesk-native-capabilities.mjs')).href}?b=${BASE_COMMIT}`);
    const candMod = await import(`${pathToFileURL(path.join(candSub, 'egdesk-native-capabilities.mjs')).href}?c=${CANDIDATE_COMMIT}`);

    const schemaFull = await buildSchemaFixtureDir();
    const install = await createFakeLauncherInstall();
    try {
      for (const version of ['0.160.1', '0.162.1', '0.171.0-alpha.13', '0.174.0-alpha.17', '0.175.0', '0.130.0']) {
        const run = (_exe, args) => {
          if (args[0] === '--version') return { status: 0, stdout: `codex-cli ${version}\n` };
          fs.cpSync(schemaFull, args[args.indexOf('--out') + 1], { recursive: true });
          return { status: 0, stdout: '' };
        };
        const outBase = Buffer.from(JSON.stringify(baseMod.inspectNativeCapabilities({ executable: install.wrapper, env: {}, cwd: install.base, run })), 'utf8');
        const outCand = Buffer.from(JSON.stringify(candMod.inspectNativeCapabilities({ executable: install.wrapper, env: {}, cwd: install.base, run })), 'utf8');
        assert.equal(Buffer.compare(outBase, outCand), 0, `off-path bytes diverged for ${version}`);
      }
    } finally {
      await rm(schemaFull, { recursive: true, force: true });
      await rm(install.base, { recursive: true, force: true });
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
