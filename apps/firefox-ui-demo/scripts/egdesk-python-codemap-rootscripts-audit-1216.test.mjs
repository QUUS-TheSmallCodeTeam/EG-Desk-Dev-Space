// Security & reliability regression tests for root installers (setup.sh, setup.bat, mrun.py)
// and root scripts/*.mjs (임시 이름(승인 대기)).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const PYTHON_BIN = fs.existsSync('/opt/anaconda3/bin/python3')
  ? '/opt/anaconda3/bin/python3'
  : 'python3';

function makeTempSetupEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-setup-audit-1216-'));
  const work = path.join(base, 'proj');
  const home = path.join(base, 'home');
  const refDir = path.join(work, 'references');
  const claudeDir = path.join(home, '.claude');
  fs.mkdirSync(refDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  const scriptCopy = path.join(work, 'setup.sh');
  fs.copyFileSync(path.join(REPO_ROOT, 'setup.sh'), scriptCopy);
  fs.chmodSync(scriptCopy, 0o755);
  return { base, work, home, refDir, claudeDir, scriptCopy };
}

function runSetup(envInfo, args) {
  return spawnSync('/bin/bash', [envInfo.scriptCopy, ...args], {
    cwd: envInfo.work,
    env: {
      PATH: process.env.PATH,
      HOME: envInfo.home,
      LANG: 'C.UTF-8',
    },
    encoding: 'utf8',
    timeout: 4000,
  });
}

test('setup.sh passes bash -n and handles --check without ((healthy++)) or empty-array crashes', () => {
  const syntax = spawnSync('/bin/bash', ['-n', path.join(REPO_ROOT, 'setup.sh')], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const env = makeTempSetupEnv();
  try {
    // 1) Empty project-refs.txt must not trigger Bash 3.2 unbound array crash in check_orphans
    fs.writeFileSync(path.join(env.refDir, 'project-refs.txt'), '# empty\n');
    const emptyCheck = runSetup(env, ['--check']);
    assert.equal(emptyCheck.status, 0, `empty --check failed: ${emptyCheck.stderr}`);
    assert.match(emptyCheck.stdout, /Healthy: 0 \| Missing: 0/);

    // 2) Non-empty refs (docs + git) must increment healthy/missing from 0 without set -e abort
    fs.writeFileSync(
      path.join(env.claudeDir, 'eg-library.tsv'),
      '\tmydocs\tdocs\ttag1\tdesc with | pipe\nhttps://github.com/org/repo.git\tmygit\tgit\ttag2\tgit desc\n',
    );
    fs.mkdirSync(path.join(env.refDir, 'mydocs'), { recursive: true });
    fs.writeFileSync(path.join(env.refDir, 'project-refs.txt'), "mydocs\n'unbalanced-quote\n../escape\nmygit");
    const check = runSetup(env, ['--check']);
    assert.equal(check.status, 0, `--check failed: ${check.stderr}`);
    assert.match(check.stdout, /Healthy: 1 \| Missing: 1/);
  } finally {
    fs.rmSync(env.base, { recursive: true, force: true });
  }
});

test('setup.sh --remove works without top-level local crash and blocks traversal and symlink deletion', () => {
  const env = makeTempSetupEnv();
  try {
    const outsideVictim = path.join(env.base, 'victim-dir');
    fs.mkdirSync(outsideVictim, { recursive: true });
    fs.writeFileSync(path.join(outsideVictim, 'keep.txt'), 'SAFE');

    fs.writeFileSync(path.join(env.claudeDir, 'eg-library.tsv'), '\tgoodref\tdocs\ttags\tdesc\n');
    fs.writeFileSync(path.join(env.refDir, 'project-refs.txt'), 'goodref\n');
    fs.mkdirSync(path.join(env.refDir, 'goodref'), { recursive: true });

    // Valid removal must succeed (previously crashed with "local: can only be used in a function")
    const ok = runSetup(env, ['--remove', 'goodref']);
    assert.equal(ok.status, 0, `--remove goodref failed: ${ok.stderr}`);
    assert.equal(fs.existsSync(path.join(env.refDir, 'goodref')), false);

    // Traversal attempts must be rejected and must not touch outside files
    for (const bad of ['..', '../victim-dir', '.', 'a/b', '-rf']) {
      const res = runSetup(env, ['--remove', bad]);
      assert.notEqual(res.status, 0, `expected --remove ${bad} to fail`);
    }
    assert.equal(fs.readFileSync(path.join(outsideVictim, 'keep.txt'), 'utf8'), 'SAFE');

    // Symlink inside references/ must be refused
    fs.symlinkSync(outsideVictim, path.join(env.refDir, 'evil-link'));
    fs.writeFileSync(path.join(env.refDir, 'project-refs.txt'), 'evil-link\n');
    const symRes = runSetup(env, ['--remove', 'evil-link']);
    assert.notEqual(symRes.status, 0, 'expected symlink removal to be refused');
    assert.equal(fs.readFileSync(path.join(outsideVictim, 'keep.txt'), 'utf8'), 'SAFE');
  } finally {
    fs.rmSync(env.base, { recursive: true, force: true });
  }
});

test('setup.sh validates CLI args, blocks unsafe URLs/TSV injection/symlinks, and preserves docs entries on --edit', () => {
  const env = makeTempSetupEnv();
  try {
    fs.writeFileSync(path.join(env.refDir, 'project-refs.txt'), 'mydocs\n');

    // Missing required arguments fail cleanly (not unbound variable)
    for (const argv of [['--add', 'onlyname'], ['--add-global', 'onlyname'], ['--edit'], ['--remove']]) {
      const res = runSetup(env, argv);
      assert.notEqual(res.status, 0);
      assert.doesNotMatch(res.stderr, /unbound variable/i);
    }

    // Unsafe URLs and names rejected
    for (const badUrl of ['--upload-pack=sh', 'ext::sh -c id', 'file:///etc/passwd', 'https://a.com/x y']) {
      const res = runSetup(env, ['--add-global', 'goodname', badUrl]);
      assert.notEqual(res.status, 0, `expected URL ${badUrl} to be rejected`);
    }
    const tabInject = runSetup(env, ['--add-global', 'goodname', 'https://github.com/o/r.git', '--desc', 'a\tb']);
    assert.notEqual(tabInject.status, 0, 'tab injection in --desc must be rejected');

    // Symlinked registry file rejected
    const outsideFile = path.join(env.base, 'outside.tsv');
    fs.writeFileSync(outsideFile, 'KEEP');
    fs.symlinkSync(outsideFile, path.join(env.claudeDir, 'eg-library.tsv'));
    const symReg = runSetup(env, ['--add-global', 'goodname', 'https://github.com/o/r.git']);
    assert.notEqual(symReg.status, 0);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'KEEP');
    fs.unlinkSync(path.join(env.claudeDir, 'eg-library.tsv'));

    // --edit on docs entry (empty col 1) with pipe in desc works cleanly and leaves no temp files
    fs.writeFileSync(path.join(env.claudeDir, 'eg-library.tsv'), '\tmydocs\tdocs\toldtag\told | desc\n');
    const editRes = runSetup(env, ['--edit', 'mydocs', '--tags', 'newtag', '--desc', 'new | desc']);
    assert.equal(editRes.status, 0, `--edit docs failed: ${editRes.stderr}`);
    const regContent = fs.readFileSync(path.join(env.claudeDir, 'eg-library.tsv'), 'utf8');
    assert.equal(regContent.trimEnd(), '\tmydocs\tdocs\tnewtag\tnew | desc');

    // No leftover temp files in claudeDir or refDir
    const leftoverClaude = fs.readdirSync(env.claudeDir).filter((f) => f.startsWith('.setup-tmp.'));
    const leftoverRef = fs.readdirSync(env.refDir).filter((f) => f.startsWith('.setup-tmp.'));
    assert.deepEqual(leftoverClaude, []);
    assert.deepEqual(leftoverRef, []);
  } finally {
    fs.rmSync(env.base, { recursive: true, force: true });
  }
});

test('setup.bat eliminates parenthesized labels, %VAR% injection, unsafe rmdir, and unhardened git calls', () => {
  const bat = fs.readFileSync(path.join(REPO_ROOT, 'setup.bat'), 'utf8');

  // 1) No labels (:label) inside parenthesized if (...) blocks, and no unescaped ')' in echo inside blocks
  let depth = 0;
  for (const [idx, rawLine] of bat.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || /^REM\b/i.test(line)) continue;
    if (/^\)/.test(line)) {
      depth = Math.max(0, depth - 1);
    }
    if (/^:[A-Za-z0-9_]+/.test(line)) {
      assert.equal(depth, 0, `label ${line} at line ${idx + 1} is inside a parenthesized block`);
    }
    if (depth > 0 && /^echo[\s(]/i.test(line)) {
      assert.doesNotMatch(line, /(?<!\^)\)/, `unescaped ')' in echo inside block at line ${idx + 1}: ${line}`);
    }
    if (/\($/.test(line)) {
      depth += 1;
    }
  }
  assert.equal(depth, 0, 'unbalanced parenthesized blocks in setup.bat');

  // 2) Strict validation subroutines exist and are called before destructive operations
  assert.match(bat, /^:validate_ref_name$/m);
  assert.match(bat, /^:validate_url$/m);
  assert.match(bat, /call :validate_ref_name "!REMOVE_NAME!"/);
  assert.match(bat, /findstr \/i "l" >nul && \(/);

  // 3) No parse-time %ADD_NAME% / %REMOVE_NAME% / %ADD_URL% / %ADD_TAGS% / %ADD_DESC% / %EDIT_NAME% expansion
  assert.doesNotMatch(bat, /%(?:ADD_NAME|ADD_URL|ADD_TAGS|ADD_DESC|EDIT_NAME|REMOVE_NAME)%/);

  // 4) Every git command includes core.fsmonitor=false and core.hooksPath=/dev/null and protocol.file.allow=never
  const gitLines = bat.split(/\r?\n/).filter((l) => /^\s*git\s+/i.test(l));
  assert.ok(gitLines.length >= 6, 'expected git invocations in setup.bat');
  for (const line of gitLines) {
    assert.match(line, /-c core\.fsmonitor=false/, `missing fsmonitor guard: ${line}`);
    assert.match(line, /-c core\.hooksPath=\/dev\/null/, `missing hooksPath guard: ${line}`);
    assert.match(line, /-c protocol\.file\.allow=never/, `missing protocol guard: ${line}`);
    if (/\bclone\b/.test(line)) {
      assert.match(line, /clone --depth 1 -- "/, `missing -- end-of-options in clone: ${line}`);
    }
  }

  // 5) Every pushd guards its block with && (
  const pushdLines = bat.split(/\r?\n/).filter((l) => /^\s*pushd\s+/i.test(l));
  assert.ok(pushdLines.length >= 3);
  for (const line of pushdLines) {
    assert.match(line, /&&\s*\($/, `unguarded pushd: ${line}`);
  }
});

test('mrun.py enforces bounded packet framing, rejects invalid headers/FIFOs/oversized scripts, and has no bare except', () => {
  const mrunSrc = fs.readFileSync(path.join(REPO_ROOT, 'mrun.py'), 'utf8');
  assert.doesNotMatch(mrunSrc, /^\s*except\s*:/m, 'mrun.py must not contain bare except:');

  const probeScript = `
import os, socket, sys, tempfile, threading
sys.path.insert(0, sys.argv[1])
import mrun

# 1) Back-to-back packets preserve framing
a, b = socket.socketpair()
try:
    b.sendall(b'5:[1,2]6:[3,45]')
    assert mrun.recv_pkt(a, timeout=2) == [1, 2]
    assert mrun.recv_pkt(a, timeout=2) == [3, 45]
finally:
    a.close(); b.close()

# 2) Oversized length prefix rejected immediately without reading body
a, b = socket.socketpair()
try:
    b.sendall(b'999999999:{}')
    raised = False
    try:
        mrun.recv_pkt(a, timeout=2, max_bytes=1024)
    except ValueError:
        raised = True
    assert raised, 'oversized packet must raise ValueError'
finally:
    a.close(); b.close()

# 3) Negative and non-digit headers rejected immediately
for bad in (b'-5:hello', b'HTTP/1.1 200\\r\\n', b':{}'):
    a, b = socket.socketpair()
    try:
        b.sendall(bad)
        raised = False
        try:
            mrun.recv_pkt(a, timeout=2)
        except ValueError:
            raised = True
        assert raised, f'malformed header {bad!r} must raise ValueError'
    finally:
        a.close(); b.close()

# 4) load_script rejects FIFO and oversized file instead of hanging or executing filename as JS
tmp = tempfile.mkdtemp(prefix='mrun-audit-')
try:
    fifo = os.path.join(tmp, 'pipe.js')
    os.mkfifo(fifo)
    raised = False
    try:
        mrun.load_script(fifo)
    except ValueError:
        raised = True
    assert raised, 'FIFO must raise ValueError'

    big = os.path.join(tmp, 'big.js')
    with open(big, 'wb') as f:
        f.write(b'x' * 2048)
    raised = False
    try:
        mrun.load_script(big, max_bytes=1024)
    except ValueError:
        raised = True
    assert raised, 'oversized file must raise ValueError'

    inline_code, from_file = mrun.load_script('return 1 + 1;')
    assert not from_file and inline_code == 'return 1 + 1;'
finally:
    import shutil
    shutil.rmtree(tmp, ignore_errors=True)
print('MRUN_OK')
`;

  const out = execFileSync(PYTHON_BIN, ['-c', probeScript, REPO_ROOT], {
    encoding: 'utf8',
    timeout: 4000,
  });
  assert.match(out, /MRUN_OK/);
});

test('scripts/dev.mjs derives rootDir dynamically and registers error/PID-safe shutdown handlers', () => {
  const devSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'dev.mjs'), 'utf8');
  assert.doesNotMatch(devSrc, /\/Users\/[A-Za-z0-9._-]+\//, 'dev.mjs must not hardcode developer home path');
  assert.match(devSrc, /fileURLToPath\(import\.meta\.url\)/);
  assert.match(devSrc, /viteProcess\.on\('error'/);
  assert.match(devSrc, /tscProcess\.on\('error'/);
  assert.match(devSrc, /child\.on\('error'/);
  assert.match(devSrc, /exitCode !== null/);
});

test('scripts/validate-capability-scenarios.mjs and validate-design-closure.mjs block repo-escape links, malformed URIs, and prototype collisions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-validators-audit-1216-'));
  try {
    // Prepare isolated miniature repo layout for validate-capability-scenarios.mjs
    const scriptsDir = path.join(tmp, 'scripts');
    const docDir = path.join(tmp, 'docs', 'references', 'design-synthesis');
    fs.mkdirSync(scriptsDir, { recursive: true });
    fs.mkdirSync(docDir, { recursive: true });
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'validate-capability-scenarios.mjs'),
      path.join(scriptsDir, 'validate-capability-scenarios.mjs'),
    );
    fs.writeFileSync(
      path.join(docDir, 'egdesk-capability-scenario-connected-agent-work.md'),
      '[escape](../../../../../../../../etc/hosts#root)\n[baduri](foo%2Gbar.md)\n',
    );
    const capRes = spawnSync(process.execPath, [path.join(scriptsDir, 'validate-capability-scenarios.mjs')], {
      encoding: 'utf8',
      timeout: 4000,
    });
    assert.equal(capRes.status, 1);
    const capJson = JSON.parse(capRes.stdout);
    assert.ok(
      capJson.failures.some((f) => f.includes('link escapes repository root')),
      `expected repo-escape failure, got: ${JSON.stringify(capJson.failures)}`,
    );
    assert.ok(
      capJson.failures.some((f) => f.includes('malformed URI in link')),
      `expected malformed URI failure, got: ${JSON.stringify(capJson.failures)}`,
    );

    // Prepare isolated miniature repo layout for validate-design-closure.mjs
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'validate-design-closure.mjs'),
      path.join(scriptsDir, 'validate-design-closure.mjs'),
    );
    const codexDir = path.join(tmp, 'docs', 'codex');
    const ideasDir = path.join(tmp, 'ideas', 'confirmed');
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(ideasDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, 'egdesk-product-documentation-governance.md'),
      [
        '<!-- DESIGN-CLOSURE-REGISTRY:START -->',
        '| `Q-TEST-01` | `toString` | x | y | z | NOT-NEEDED | PLANNED-NOT-RUN [v](v.md) | [REV-1] |',
        '<!-- DESIGN-CLOSURE-REGISTRY:END -->',
        '[escape](../../../../../../../../etc/hosts#root)',
        '[baduri](foo%2Gbar.md)',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(codexDir, 'egdesk-product-interaction-trace-atlas-editorial-ledger.md'), '');
    fs.writeFileSync(path.join(docDir, 'egdesk-ux-realization-proposals.md'), '');
    fs.writeFileSync(path.join(ideasDir, 'EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md'), '');
    fs.writeFileSync(path.join(ideasDir, 'EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md'), '');

    const dcRes = spawnSync(process.execPath, [path.join(scriptsDir, 'validate-design-closure.mjs')], {
      encoding: 'utf8',
      timeout: 4000,
    });
    assert.equal(dcRes.status, 1);
    const dcJson = JSON.parse(dcRes.stdout);
    assert.equal(dcJson.status_counts.toString, 1, 'statusCounts must not collide with Object.prototype.toString');
    assert.ok(
      dcJson.failures.some((f) => f.includes('link escapes repository root')),
      `expected repo-escape failure, got: ${JSON.stringify(dcJson.failures)}`,
    );
    assert.ok(
      dcJson.failures.some((f) => f.includes('malformed URI in link')),
      `expected malformed URI failure, got: ${JSON.stringify(dcJson.failures)}`,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
