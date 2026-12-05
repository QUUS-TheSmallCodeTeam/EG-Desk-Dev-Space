// Unit tests for apps/firefox-ui-demo/scripts/egdesk-git-show-cache.support.mjs:
// byte-for-byte identity, 0 git re-executions on memory/disk hits, non-pinned ref bypass,
// failure non-caching, atomic concurrent multi-process safety, and EGUARD propagation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  clearGitShowMemoryCache,
  execGitSyncCached,
  getGitShowCacheKey,
  gitShowBufferCached,
  gitShowCached,
  gitShowSpecCached,
  isPinnedCommitHash,
  normalizeGitRelPath,
  resolveGitRepoRoot,
} from './egdesk-git-show-cache.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = resolveGitRepoRoot(APP_DIR);
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const BASE_COMMIT = 'e7b837ffa5c81e0dd28e06b6d0ad5cfb82626dbd';
const SURFACE_JS_REL = 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js';
const HELPER_REL = 'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isGuardError(err) {
  return err?.code === 'EGUARD' || String(err?.message || '').includes('EGUARD');
}

test('isPinnedCommitHash accepts only 7..40 lowercase hex hashes and rejects mutable refs', () => {
  assert.equal(isPinnedCommitHash('e7b837f'), true);
  assert.equal(isPinnedCommitHash('e7b837ff'), true);
  assert.equal(isPinnedCommitHash(BASE_COMMIT), true);

  for (const bad of [
    '',
    '123456',
    'e7b837ffa5c81e0dd28e06b6d0ad5cfb82626dbd1',
    'E7B837FF',
    'HEAD',
    'HEAD~1',
    'main',
    'origin/main',
    'lane/o-conflictvis',
    'e7b837ff^{commit}',
    'e7b837ff^',
    'e7b837ff~1',
    ' e7b837ff',
    null,
    undefined,
  ]) {
    assert.equal(isPinnedCommitHash(bad), false, `expected false for ${JSON.stringify(bad)}`);
  }
});

test('memory cache and disk cache hit with 0 git re-executions and preserve exact bytes', (t) => {
  clearGitShowMemoryCache();
  const cacheDir = makeTempDir(t, 'gsc-hit.');
  const fakeRoot = '/fake/repo/root';
  const payload = Buffer.from('line1\r\nline2\0binary\xff\xfe\n', 'latin1');
  let calls = 0;
  const spyExec = (cmd, args) => {
    calls++;
    assert.equal(cmd, 'git');
    assert.equal(args[0], 'show');
    return payload;
  };

  // Cold miss -> executes once and writes atomically to disk
  const buf1 = gitShowBufferCached('106f1e84', 'apps/firefox-ui-demo/test.bin', {
    repoRoot: fakeRoot,
    cacheDir,
    execFileSync: spyExec,
  });
  assert.equal(calls, 1);
  assert.equal(Buffer.compare(buf1, payload), 0);

  // Mutating caller buffer must not corrupt cached entry
  buf1[0] = 0x00;

  // In-process memory hit -> 0 additional executions
  const buf2 = gitShowBufferCached('106f1e84', 'apps/firefox-ui-demo/test.bin', {
    repoRoot: fakeRoot,
    cacheDir,
    execFileSync: spyExec,
  });
  assert.equal(calls, 1);
  assert.equal(Buffer.compare(buf2, payload), 0);

  // Disk cache hit after clearing memory cache -> 0 additional executions
  clearGitShowMemoryCache();
  const buf3 = gitShowBufferCached('106f1e84', 'apps/firefox-ui-demo/test.bin', {
    repoRoot: fakeRoot,
    cacheDir,
    execFileSync: spyExec,
  });
  assert.equal(calls, 1);
  assert.equal(Buffer.compare(buf3, payload), 0);

  // Verify exact cache key filename and zero leftover .tmp files
  const expectedKey = getGitShowCacheKey(fakeRoot, '106f1e84', 'apps/firefox-ui-demo/test.bin');
  const entries = fs.readdirSync(cacheDir);
  assert.deepEqual(entries, [expectedKey]);
});

test('mutable refs (HEAD, branch, worktree) bypass both memory and disk cache', (t) => {
  clearGitShowMemoryCache();
  const cacheDir = makeTempDir(t, 'gsc-mut.');
  const fakeRoot = '/fake/repo/root';
  let calls = 0;
  const spyExec = (_cmd, args) => {
    calls++;
    return Buffer.from(`call-${calls}:${args[1]}`, 'utf8');
  };

  for (const ref of ['HEAD', 'main', 'origin/main', 'HEAD~1', 'lane/test']) {
    const before = calls;
    const r1 = gitShowCached(ref, 'apps/a.txt', { repoRoot: fakeRoot, cacheDir, execFileSync: spyExec });
    const r2 = gitShowCached(ref, 'apps/a.txt', { repoRoot: fakeRoot, cacheDir, execFileSync: spyExec });
    assert.equal(calls, before + 2, `ref ${ref} must invoke git every time`);
    assert.notEqual(r1, r2, `ref ${ref} must not return stale cached value`);
  }
  assert.deepEqual(fs.readdirSync(cacheDir), [], 'no disk cache files should be created for mutable refs');
});

test('git show failures are not cached and propagate the exact error', (t) => {
  clearGitShowMemoryCache();
  const cacheDir = makeTempDir(t, 'gsc-err.');
  const fakeRoot = '/fake/repo/root';
  let calls = 0;
  const errObj = Object.assign(new Error('fatal: path does not exist'), { status: 128 });
  const spyExec = () => {
    calls++;
    throw errObj;
  };

  assert.throws(
    () => gitShowCached('deadbeef', 'apps/missing.txt', { repoRoot: fakeRoot, cacheDir, execFileSync: spyExec }),
    (err) => err === errObj,
  );
  assert.throws(
    () => gitShowCached('deadbeef', 'apps/missing.txt', { repoRoot: fakeRoot, cacheDir, execFileSync: spyExec }),
    (err) => err === errObj,
  );
  assert.equal(calls, 2);
  assert.deepEqual(fs.readdirSync(cacheDir), []);
});

test('EGUARD error propagates untouched via injected execFileSync', (t) => {
  clearGitShowMemoryCache();
  const cacheDir = makeTempDir(t, 'gsc-guard-inj.');
  const guardErr = Object.assign(new Error('GUARD_BLOCKED child_process.execFileSync(git)'), { code: 'EGUARD' });
  const spyExec = () => { throw guardErr; };

  assert.throws(
    () => gitShowCached('106f1e84', 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js', {
      repoRoot: '/fake/repo/root',
      cacheDir,
      execFileSync: spyExec,
    }),
    (err) => err === guardErr && err.code === 'EGUARD',
  );
  assert.deepEqual(fs.readdirSync(cacheDir), []);
});

test('byte-for-byte identity against raw git show (2.8MB surface JS + relative ./ path normalization)', (t) => {
  clearGitShowMemoryCache();
  assert.ok(REPO_ROOT, 'must resolve git repo root');
  let rawSurfaceBuf;
  let rawHelperText;
  try {
    rawSurfaceBuf = execFileSync('git', ['show', `${BASE_COMMIT}:${SURFACE_JS_REL}`], {
      cwd: REPO_ROOT,
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    rawHelperText = execFileSync('git', ['show', `${BASE_COMMIT}:${HELPER_REL}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by EGUARD');
    return t.skip(`pinned commit ${BASE_COMMIT} unavailable`);
  }

  const cacheDir = makeTempDir(t, 'gsc-real.');
  const cachedBuf = gitShowBufferCached(BASE_COMMIT, SURFACE_JS_REL, { cwd: REPO_ROOT, cacheDir });
  assert.equal(Buffer.compare(cachedBuf, rawSurfaceBuf), 0, 'buffer bytes must match raw git show 100%');
  assert.ok(cachedBuf.length > 1_000_000, 'surface JS should be >1MB');

  // Relative ./ path from APP_DIR must normalize to the exact same cache key and bytes
  assert.equal(
    normalizeGitRelPath(REPO_ROOT, APP_DIR, './overlay/JS/eg-desk-surface.uc.js'),
    SURFACE_JS_REL,
  );
  clearGitShowMemoryCache();
  const cachedViaRelative = gitShowCached(BASE_COMMIT, './overlay/JS/eg-desk-surface.uc.js', {
    cwd: APP_DIR,
    cacheDir,
    execFileSync: () => { throw new Error('should have hit disk cache via normalized relative path'); },
  });
  assert.equal(cachedViaRelative, rawSurfaceBuf.toString('utf8'));

  // gitShowSpecCached must also match exact string
  const cachedHelper = gitShowSpecCached(`${BASE_COMMIT}:${HELPER_REL}`, { cwd: REPO_ROOT, cacheDir });
  assert.equal(cachedHelper, rawHelperText);

  // execGitSyncCached returns Buffer when encoding is omitted, string when encoding is utf8, and passes non-show through
  const asBuf = execGitSyncCached(['show', `${BASE_COMMIT}:${HELPER_REL}`], { cwd: REPO_ROOT, cacheDir });
  assert.ok(Buffer.isBuffer(asBuf));
  assert.equal(asBuf.toString('utf8'), rawHelperText);
  const asStr = execGitSyncCached(['show', `${BASE_COMMIT}:${HELPER_REL}`], { cwd: REPO_ROOT, cacheDir, encoding: 'utf8' });
  assert.equal(asStr, rawHelperText);
});

test('atomic concurrent multi-process access returns identical bytes with zero leftover temp files', async (t) => {
  let expectedSha;
  try {
    const raw = execFileSync('git', ['show', `${BASE_COMMIT}:${SURFACE_JS_REL}`], {
      cwd: REPO_ROOT,
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expectedSha = crypto.createHash('sha256').update(raw).digest('hex');
  } catch (err) {
    if (isGuardError(err)) return t.skip('child processes blocked by EGUARD');
    return t.skip(`pinned commit ${BASE_COMMIT} unavailable`);
  }

  const cacheDir = makeTempDir(t, 'gsc-conc.');
  const helperUrl = pathToFileURL(path.join(HERE, 'egdesk-git-show-cache.support.mjs')).href;
  const workerCode = `
    import crypto from 'node:crypto';
    import { gitShowBufferCached } from ${JSON.stringify(helperUrl)};
    const buf = gitShowBufferCached(${JSON.stringify(BASE_COMMIT)}, ${JSON.stringify(SURFACE_JS_REL)}, {
      cwd: ${JSON.stringify(REPO_ROOT)},
      cacheDir: ${JSON.stringify(cacheDir)},
    });
    process.stdout.write(crypto.createHash('sha256').update(buf).digest('hex'));
  `;

  const workers = Array.from({ length: 8 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', workerCode], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  }));

  const results = await Promise.all(workers);
  for (const r of results) {
    assert.equal(r.code, 0, `worker failed: ${r.err}`);
    assert.equal(r.out, expectedSha, 'every concurrent process must observe exact full bytes');
  }
  const listAllFiles = (dir) => {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out.push(...listAllFiles(full));
      else out.push(path.relative(cacheDir, full));
    }
    return out;
  };
  const files = listAllFiles(cacheDir);
  assert.ok(files.length >= 1 && files.length <= 2, `expected 1-2 cache files (tree+blob), got ${files.join(', ')}`);
  assert.ok(!files.some((f) => f.endsWith('.tmp')), 'no temporary files may remain');
});

test('cross-commit blob deduplication shares one cached blob across distinct commits', (t) => {
  const commitA = 'fb7e691576d99d90a3034a4bce28f8911b927d7d';
  const commitB = '0a68385e4df8add3ba2d14750287b805ace15b98';
  let rawA;
  let rawB;
  try {
    rawA = execFileSync('git', ['show', `${commitA}:${SURFACE_JS_REL}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    rawB = execFileSync('git', ['show', `${commitB}:${SURFACE_JS_REL}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by EGUARD');
    return t.skip('pinned commits unavailable');
  }
  assert.equal(rawA, rawB, 'precondition: fixture commits share identical surface JS blob');

  clearGitShowMemoryCache();
  const cacheDir = makeTempDir(t, 'gsc-dedup.');
  const gotA = gitShowCached(commitA, SURFACE_JS_REL, { cwd: REPO_ROOT, cacheDir });
  const gotB = gitShowCached(commitB, SURFACE_JS_REL, { cwd: REPO_ROOT, cacheDir });
  assert.equal(gotA, rawA);
  assert.equal(gotB, rawB);
  const blobFiles = fs.readdirSync(path.join(cacheDir, 'blobs'));
  assert.equal(blobFiles.length, 1, 'identical blob across two commits must be stored once on disk');
});

test('EGUARD preload still throws EGUARD even when disk cache is pre-warmed', (t) => {
  try {
    execFileSync(process.execPath, ['-e', '0'], { timeout: 5000, stdio: 'ignore' });
  } catch (err) {
    if (isGuardError(err)) return t.skip('child processes already blocked by EGUARD');
    throw err;
  }

  const dir = makeTempDir(t, 'gsc-eguard-sub.');
  const cacheDir = path.join(dir, 'cache');
  // Pre-warm the disk cache for BASE_COMMIT + HELPER_REL
  clearGitShowMemoryCache();
  gitShowCached(BASE_COMMIT, HELPER_REL, { cwd: REPO_ROOT, cacheDir });
  assert.ok(fs.readdirSync(cacheDir).length >= 1, 'disk cache should be pre-warmed');

  // Create a minimal guard preload mirroring guard.mjs child_process blocking + syncBuiltinESMExports
  const preloadPath = path.join(dir, 'mini-guard.mjs');
  fs.writeFileSync(preloadPath, [
    "import { createRequire, syncBuiltinESMExports } from 'node:module';",
    'const require = createRequire(import.meta.url);',
    "const cp = require('node:child_process');",
    "const block = (what) => { const e = new Error('GUARD_BLOCKED ' + what); e.code = 'EGUARD'; throw e; };",
    "for (const n of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {",
    '  cp[n] = (...a) => block(`child_process.${n}(${String(a[0]).slice(0, 80)})`);',
    '}',
    'syncBuiltinESMExports();',
  ].join('\n'));

  const helperUrl = pathToFileURL(path.join(HERE, 'egdesk-git-show-cache.support.mjs')).href;
  const checkCode = `
    import assert from 'node:assert/strict';
    import { gitShowCached } from ${JSON.stringify(helperUrl)};
    let caught = null;
    try {
      gitShowCached(${JSON.stringify(BASE_COMMIT)}, ${JSON.stringify(HELPER_REL)}, {
        cwd: ${JSON.stringify(REPO_ROOT)},
        cacheDir: ${JSON.stringify(cacheDir)},
      });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, 'must throw under guard preload even with warm disk cache');
    assert.equal(caught.code, 'EGUARD');
    assert.ok(caught.message.startsWith('GUARD_BLOCKED child_process.execFileSync('));
  `;

  execFileSync(process.execPath, ['--import', pathToFileURL(preloadPath).href, '--input-type=module', '-e', checkCode], {
    stdio: 'pipe',
  });
});
