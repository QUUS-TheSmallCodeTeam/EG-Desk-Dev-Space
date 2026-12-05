// Unit tests for apps/firefox-ui-demo/scripts/egdesk-git-show-cache.support.mjs:
// 100% byte-for-byte identity vs `git show` (UTF-8, large 2.8MB file, multi-chunk streaming,
// newlines/special chars/binary/empty files, missing-path error handling), zero temporary disk bytes,
// single persistent `git cat-file --batch` process per test process, memory Map hit with 0 git calls,
// EGDESK_GIT_SHOW_CACHE=0 disable switch, mutable ref bypass, and EGUARD propagation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  clearGitShowMemoryCache,
  closeGitShowBatchWorkers,
  execGitSyncCached,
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

test('in-process memory cache hits with 0 git re-executions and preserves exact bytes', () => {
  clearGitShowMemoryCache();
  const fakeRoot = '/fake/repo/root';
  const payload = Buffer.from('line1\r\nline2\0binary\xff\xfe\n', 'latin1');
  let calls = 0;
  const spyExec = (cmd, args) => {
    calls++;
    assert.equal(cmd, 'git');
    assert.equal(args[0], 'show');
    return payload;
  };

  const buf1 = gitShowBufferCached('106f1e84', 'apps/firefox-ui-demo/test.bin', {
    repoRoot: fakeRoot,
    execFileSync: spyExec,
  });
  assert.equal(calls, 1);
  assert.equal(Buffer.compare(buf1, payload), 0);

  // Mutating caller buffer must not corrupt cached entry
  buf1[0] = 0x00;

  const buf2 = gitShowBufferCached('106f1e84', 'apps/firefox-ui-demo/test.bin', {
    repoRoot: fakeRoot,
    execFileSync: spyExec,
  });
  assert.equal(calls, 1);
  assert.equal(Buffer.compare(buf2, payload), 0);
});

test('mutable refs (HEAD, branch, worktree) bypass memory cache completely', () => {
  clearGitShowMemoryCache();
  const fakeRoot = '/fake/repo/root';
  let calls = 0;
  const spyExec = (_cmd, args) => {
    calls++;
    return Buffer.from(`call-${calls}:${args[1]}`, 'utf8');
  };

  for (const ref of ['HEAD', 'main', 'origin/main', 'HEAD~1', 'lane/test']) {
    const before = calls;
    const r1 = gitShowCached(ref, 'apps/a.txt', { repoRoot: fakeRoot, execFileSync: spyExec });
    const r2 = gitShowCached(ref, 'apps/a.txt', { repoRoot: fakeRoot, execFileSync: spyExec });
    assert.equal(calls, before + 2, `ref ${ref} must invoke git every time`);
    assert.notEqual(r1, r2, `ref ${ref} must not return stale cached value`);
  }
});

test('EGDESK_GIT_SHOW_CACHE=0 and noCache disable both memory cache and batch worker', (t) => {
  clearGitShowMemoryCache();
  const prev = process.env.EGDESK_GIT_SHOW_CACHE;
  t.after(() => {
    if (prev === undefined) delete process.env.EGDESK_GIT_SHOW_CACHE;
    else process.env.EGDESK_GIT_SHOW_CACHE = prev;
  });

  process.env.EGDESK_GIT_SHOW_CACHE = '0';
  let calls = 0;
  const spyExec = () => {
    calls++;
    return Buffer.from(`uncached-${calls}`, 'utf8');
  };

  const a = gitShowCached('106f1e84', 'apps/a.txt', { repoRoot: '/fake/repo/root', execFileSync: spyExec });
  const b = gitShowCached('106f1e84', 'apps/a.txt', { repoRoot: '/fake/repo/root', execFileSync: spyExec });
  assert.equal(calls, 2);
  assert.notEqual(a, b);
});

test('git show failures are not cached and propagate the exact error', () => {
  clearGitShowMemoryCache();
  const fakeRoot = '/fake/repo/root';
  let calls = 0;
  const errObj = Object.assign(new Error('fatal: path does not exist'), { status: 128 });
  const spyExec = () => {
    calls++;
    throw errObj;
  };

  assert.throws(
    () => gitShowCached('deadbeef', 'apps/missing.txt', { repoRoot: fakeRoot, execFileSync: spyExec }),
    (err) => err === errObj,
  );
  assert.throws(
    () => gitShowCached('deadbeef', 'apps/missing.txt', { repoRoot: fakeRoot, execFileSync: spyExec }),
    (err) => err === errObj,
  );
  assert.equal(calls, 2);
});

test('EGUARD error propagates untouched via injected execFileSync', () => {
  clearGitShowMemoryCache();
  const guardErr = Object.assign(new Error('GUARD_BLOCKED child_process.execFileSync(git)'), { code: 'EGUARD' });
  const spyExec = () => { throw guardErr; };

  assert.throws(
    () => gitShowCached('106f1e84', SURFACE_JS_REL, {
      repoRoot: '/fake/repo/root',
      execFileSync: spyExec,
    }),
    (err) => err === guardErr && err.code === 'EGUARD',
  );
});

test('byte-for-byte identity vs raw git show: large 2.8MB file, multi-chunk streaming, UTF-8, ./ path, and missing path error', (t) => {
  clearGitShowMemoryCache();
  t.after(() => closeGitShowBatchWorkers());
  assert.ok(REPO_ROOT, 'must resolve git repo root');

  let rawSurfaceBuf;
  let rawHelperBuf;
  try {
    rawSurfaceBuf = execFileSync('git', ['show', `${BASE_COMMIT}:${SURFACE_JS_REL}`], {
      cwd: REPO_ROOT,
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    rawHelperBuf = execFileSync('git', ['show', `${BASE_COMMIT}:${HELPER_REL}`], {
      cwd: REPO_ROOT,
      maxBuffer: 1 << 28,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by EGUARD');
    return t.skip(`pinned commit ${BASE_COMMIT} unavailable`);
  }

  // 1. Default 4 MiB SharedArrayBuffer transfer on 2.8MB file
  const cachedSurfaceBuf = gitShowBufferCached(BASE_COMMIT, SURFACE_JS_REL, { cwd: REPO_ROOT });
  assert.equal(Buffer.compare(cachedSurfaceBuf, rawSurfaceBuf), 0, '2.8MB surface JS bytes must match raw git show 100%');
  assert.ok(cachedSurfaceBuf.length > 1_000_000);

  // 2. Multi-chunk streaming (chunkCap = 65536 forces ~45 SharedArrayBuffer chunks for 2.8MB file)
  clearGitShowMemoryCache();
  const chunkedSurfaceBuf = gitShowBufferCached(BASE_COMMIT, SURFACE_JS_REL, {
    cwd: REPO_ROOT,
    chunkCap: 65536,
  });
  assert.equal(Buffer.compare(chunkedSurfaceBuf, rawSurfaceBuf), 0, 'multi-chunk streamed bytes must match raw git show 100%');

  // 3. Relative ./ path normalization hits exact same in-process memory entry
  assert.equal(
    normalizeGitRelPath(REPO_ROOT, APP_DIR, './overlay/JS/eg-desk-surface.uc.js'),
    SURFACE_JS_REL,
  );
  const viaRelative = gitShowCached(BASE_COMMIT, './overlay/JS/eg-desk-surface.uc.js', {
    cwd: APP_DIR,
    execFileSync: () => { throw new Error('expected in-process memory hit via normalized ./ path'); },
  });
  assert.equal(viaRelative, rawSurfaceBuf.toString('utf8'));

  // 4. gitShowSpecCached & execGitSyncCached Buffer vs utf8 parity
  const cachedHelperStr = gitShowSpecCached(`${BASE_COMMIT}:${HELPER_REL}`, { cwd: REPO_ROOT });
  assert.equal(cachedHelperStr, rawHelperBuf.toString('utf8'));
  const asBuf = execGitSyncCached(['show', `${BASE_COMMIT}:${HELPER_REL}`], { cwd: REPO_ROOT });
  assert.ok(Buffer.isBuffer(asBuf));
  assert.equal(Buffer.compare(asBuf, rawHelperBuf), 0);
  const asStr = execGitSyncCached(['show', `${BASE_COMMIT}:${HELPER_REL}`], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(asStr, rawHelperBuf.toString('utf8'));

  // 5. Missing path throws cleanly and leaves batch worker healthy for subsequent queries
  assert.throws(
    () => gitShowCached(BASE_COMMIT, 'apps/firefox-ui-demo/__nonexistent_path_e6__.txt', {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
    (err) => err && err.status === 128,
  );
  clearGitShowMemoryCache();
  const afterMissing = gitShowBufferCached(BASE_COMMIT, HELPER_REL, { cwd: REPO_ROOT });
  assert.equal(Buffer.compare(afterMissing, rawHelperBuf), 0, 'batch worker must stay healthy after missing path');
});

test('byte-for-byte identity on UTF-8, CRLF/LF/no-trailing-newline, empty file, binary/NUL, and special characters', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by EGUARD');
    throw err;
  }

  t.after(() => closeGitShowBatchWorkers());
  const repoDir = makeTempDir(t, 'gsc-edge-repo.');
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@local',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@local',
  };
  const runGit = (args) => execFileSync('git', args, { cwd: repoDir, env: gitEnv, stdio: 'pipe' });

  runGit(['init', '-q']);
  const fixtures = new Map([
    ['utf8-korean.txt', Buffer.from('안녕하세요! 한글 UTF-8 테스트: 🚀 ✨ «quotes»\n둘째 줄\n', 'utf8')],
    ['crlf-and-lf.txt', Buffer.from('win\r\nunix\nmac\rno-final-newline', 'utf8')],
    ['empty.txt', Buffer.alloc(0)],
    ['special-chars.txt', Buffer.from('tab\tspace "dq" \'sq\' $var `bt` \\slash\n\n\n', 'utf8')],
    ['binary-all-bytes.bin', Buffer.from(Array.from({ length: 512 }, (_, i) => i % 256))],
    ['dir with spaces/file+name(1).txt', Buffer.from('path with spaces & symbols\r\nline2', 'utf8')],
  ]);

  for (const [rel, buf] of fixtures.entries()) {
    const full = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, buf);
  }
  runGit(['add', '.']);
  runGit(['commit', '-q', '-m', 'edge fixtures']);
  const commit = runGit(['rev-parse', 'HEAD']).toString('utf8').trim();

  clearGitShowMemoryCache();
  for (const [rel, expectedBuf] of fixtures.entries()) {
    const raw = execFileSync('git', ['show', `${commit}:${rel}`], { cwd: repoDir, stdio: ['ignore', 'pipe', 'ignore'] });
    assert.equal(Buffer.compare(raw, expectedBuf), 0, `raw git show precondition for ${rel}`);

    const cachedBuf = gitShowBufferCached(commit, rel, { cwd: repoDir });
    assert.equal(Buffer.compare(cachedBuf, raw), 0, `cached buffer mismatch for ${rel}`);

    if (rel.endsWith('.txt')) {
      const cachedStr = gitShowCached(commit, rel, { cwd: repoDir, encoding: 'utf8' });
      assert.equal(cachedStr, raw.toString('utf8'), `cached utf8 string mismatch for ${rel}`);
    }
  }

  // Missing file inside temp repo must throw identically and not be cached
  assert.throws(
    () => gitShowCached(commit, 'does-not-exist.txt', { cwd: repoDir, stdio: ['ignore', 'pipe', 'ignore'] }),
    (err) => err && err.status === 128,
  );
});

test('uses a single git cat-file --batch process per process and writes 0 bytes to TMPDIR', (t) => {
  try {
    execFileSync('git', ['cat-file', '-e', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' });
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by EGUARD');
    return t.skip(`pinned commit ${BASE_COMMIT} unavailable`);
  }

  const workDir = makeTempDir(t, 'gsc-zero-disk.');
  const binDir = path.join(workDir, 'bin');
  const cleanTmp = path.join(workDir, 'empty-tmp');
  const gitLog = path.join(workDir, 'git.log');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(cleanTmp, { recursive: true });

  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const wrapperPath = path.join(binDir, 'git');
  fs.writeFileSync(wrapperPath, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(gitLog)}\nexec ${JSON.stringify(realGit)} "$@"\n`);
  fs.chmodSync(wrapperPath, 0o755);

  const helperUrl = pathToFileURL(path.join(HERE, 'egdesk-git-show-cache.support.mjs')).href;
  const probeScript = `
    import assert from 'node:assert/strict';
    import { gitShowCached, gitShowBufferCached, closeGitShowBatchWorkers } from ${JSON.stringify(helperUrl)};
    const paths = [
      'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
      'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
      'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
      'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
      'apps/firefox-ui-demo/helper/codex-chat-runtime.mjs',
    ];
    for (let round = 0; round < 3; round++) {
      for (const p of paths) {
        const s = gitShowCached(${JSON.stringify(BASE_COMMIT)}, p, { cwd: ${JSON.stringify(REPO_ROOT)} });
        assert.ok(s.length > 100);
      }
    }
    const b = gitShowBufferCached(${JSON.stringify(BASE_COMMIT)}, paths[0], { cwd: ${JSON.stringify(REPO_ROOT)} });
    assert.ok(b.length > 1_000_000);
    closeGitShowBatchWorkers();
  `;

  execFileSync(process.execPath, ['--input-type=module', '-e', probeScript], {
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH || ''}`,
      TMPDIR: cleanTmp,
    },
    stdio: 'pipe',
  });

  const logged = fs.readFileSync(gitLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.deepEqual(logged, ['cat-file --batch'], `expected exactly 1 git cat-file --batch process, got: ${JSON.stringify(logged)}`);
  assert.deepEqual(fs.readdirSync(cleanTmp), [], 'TMPDIR must remain completely empty (0 temporary bytes)');
});

test('EGUARD preload still throws EGUARD without spawning batch worker', (t) => {
  try {
    execFileSync(process.execPath, ['-e', '0'], { timeout: 5000, stdio: 'ignore' });
  } catch (err) {
    if (isGuardError(err)) return t.skip('child processes already blocked by EGUARD');
    throw err;
  }

  const dir = makeTempDir(t, 'gsc-eguard-sub.');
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
      });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, 'must throw under guard preload');
    assert.equal(caught.code, 'EGUARD');
    assert.ok(caught.message.startsWith('GUARD_BLOCKED child_process.execFileSync('));
  `;

  execFileSync(process.execPath, ['--import', pathToFileURL(preloadPath).href, '--input-type=module', '-e', checkCode], {
    stdio: 'pipe',
  });
});
