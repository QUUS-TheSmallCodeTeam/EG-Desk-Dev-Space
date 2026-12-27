// 임시 이름(승인 대기): Pure-Node & sandboxed adversarial E2E regression suite for
// Cross-Stack Installer, Launcher, CLI & Hook Scripts (Round 2026-12-16, Cycle AU).
// Zero real Firefox launches; zero live port/profile/system-path touches.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { redactCliSecrets, runBriefCli } from './egdesk-brief-cli.mjs';
import { assertOfficialNodeUrl, validateArchiveEntries } from './install-egdesk-node.mjs';
import { validateFirefoxProfile } from './validate-firefox-profile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..', '..');
const POSIX = { skip: process.platform === 'win32' };
const PYTHON_BIN = fs.existsSync('/opt/anaconda3/bin/python3')
  ? '/opt/anaconda3/bin/python3'
  : 'python3';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const shQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

function makeTemp(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o700 });
}

function makeCapture() {
  let buf = '';
  return { stream: { write(chunk) { buf += String(chunk); } }, text: () => buf };
}

// ============================================================================
// 1. .claude/hooks/agent-bash-guard.sh
// ============================================================================

const GUARD_SH = path.join(REPO_ROOT, '.claude', 'hooks', 'agent-bash-guard.sh');
function runGuard(payload, envExtra = {}) {
  return spawnSync('/bin/bash', [GUARD_SH], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 5000,
    env: { PATH: process.env.PATH, ...envExtra },
  });
}

test('1a. agent-bash-guard.sh blocks keyword, redirection, locale/ANSI-C, env, bash-opt, alias-case & shell-stdin smuggling', POSIX, () => {
  const syntax = spawnSync('/bin/bash', ['-n', GUARD_SH], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const blocked = [
    // Shell keyword prefixes
    'if true; then git push; fi',
    'if git push; then true; fi',
    '! git push',
    'while false; do git reset --hard; done',
    'if false; then true; else git clean -fd; fi',
    'coproc git push',
    // Leading redirections
    '>/dev/null git push',
    '2>/dev/null git reset --hard',
    '> /dev/null git clean -f',
    '2>&1 git branch -D feat',
    '</dev/null git stash clear',
    '&>/dev/null git push',
    // Bash locale strings & ANSI-C octal/unicode escapes
    '$"git" push',
    "$'\\147it' push",
    "$'\\u0067it' reset --hard",
    "$'\\U00000067it' clean -fd",
    // env option smuggling
    'env -P /usr/bin git push',
    'env -S"git push"',
    'env -iS "git reset --hard"',
    'env -vS"git clean -fd"',
    // bash option smuggling & case-insensitive git -c ALIAS
    "bash --rcfile /dev/null -c 'git push'",
    "bash --init-file /dev/null -c 'git reset --hard'",
    "bash -O extglob -c 'git clean -fd'",
    'git -c ALIAS.p=push p',
    "git -c Alias.x='!git push' x",
    // Shell stdin / here-string smuggling
    'bash <<< "git push"',
    "sh <<< 'git reset --hard'",
    'echo "git push" | bash',
    "printf 'git clean -fdx\\n' | sh",
  ];
  for (const command of blocked) {
    const res = runGuard({ subagent_type: 'coding-agent', tool_input: { command } });
    assert.equal(res.status, 2, `must BLOCK: ${command} (got rc=${res.status})`);
    assert.match(res.stderr, /Blocked:/);
  }
});

test('1b. agent-bash-guard.sh allows benign compound/redirected commands and fails closed without jq', POSIX, () => {
  const safe = [
    'if true; then git status; fi',
    '! git diff --quiet',
    '2>/dev/null git diff --stat',
    'echo "git push && git clean -fdx"',
    'echo "git status" | bash',
    'env -P /usr/bin git status',
    'bash --rcfile /dev/null -c "git status"',
  ];
  for (const command of safe) {
    const res = runGuard({ subagent_type: 'coding-agent', tool_input: { command } });
    assert.equal(res.status, 0, `must ALLOW: ${command}; stderr=${res.stderr}`);
  }

  const noJq = runGuard({ subagent_type: 'coding-agent', tool_input: { command: 'git status' } }, { PATH: '/nonexistent' });
  assert.equal(noJq.status, 2);
});

// ============================================================================
// 2. apps/firefox-ui-demo/scripts/codex-hooks/source-facts-check.sh
// ============================================================================

const SOURCE_FACTS_SH = path.join(HERE, 'codex-hooks', 'source-facts-check.sh');
const ALL_FACTS = {
  'registry.rs': 'let env = Arc::new(std::env::vars_os().collect());\n',
  'command_runner.rs': 'if is_non_inheritable_env_var(k) {} command.envs(snap);\n',
  'shell_environment.rs': 'new_case_insensitive("*TOKEN*"); "CODEX_GUARDIAN_DECISIONS_API_KEY";\n',
  'session.rs': '// session_id is equal to the root thread\n',
  'hook_runtime.rs': 'session_id: sess.session_id().into(), turn_id: turn_context.sub_id.clone()\n',
  'pre-tool-use.schema.json': '{"properties":{"turn_id":{},"session_id":{}}}\n',
  'InitializeResponse.json': '{"properties":{"userAgent":{}}}\n',
};

test('2. source-facts-check.sh rejects trailing-slash & ancestor symlinks while supporting hostile Korean NFD/spaced paths', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-sfc-');
  const bin = path.join(dir, 'bin');
  const fx = path.join(dir, 'fixtures');
  fs.mkdirSync(bin);
  fs.mkdirSync(fx);
  for (const [k, v] of Object.entries(ALL_FACTS)) fs.writeFileSync(path.join(fx, k), v);
  writeExecutable(path.join(bin, 'curl'), `#!/bin/bash
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    --) shift; break ;;
    *) shift ;;
  esac
done
base="$(basename -- "$out")"
cp -- ${shQuote(fx)}"/$base" "$out"
printf '200'
`);
  const env = { PATH: `${bin}:/usr/bin:/bin`, TMPDIR: dir, HOME: dir };

  const outside = path.join(dir, 'outside');
  const linkDir = path.join(dir, 'link-dir');
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.symlinkSync(outside, linkDir);

  // Trailing-slash symlink
  const res1 = spawnSync('/bin/bash', [SOURCE_FACTS_SH, 'rust-v0.175.0', `${linkDir}/`], { encoding: 'utf8', env });
  assert.equal(res1.status, 2);
  assert.deepEqual(fs.readdirSync(outside), []);

  // Symlink ancestor
  const res2 = spawnSync('/bin/bash', [SOURCE_FACTS_SH, 'rust-v0.175.0', path.join(linkDir, 'nested', 'sub')], { encoding: 'utf8', env });
  assert.equal(res2.status, 2);
  assert.deepEqual(fs.readdirSync(outside), []);

  // Hostile spaces/quotes/$()/Korean NFD path
  const pwn = path.join(dir, 'pwn');
  const hostile = path.join(dir, '한글 폴더'.normalize('NFD'), `My 'EG' $(touch ${pwn});Desk`);
  const res3 = spawnSync('/bin/bash', [SOURCE_FACTS_SH, 'rust-v0.175.0', hostile], { encoding: 'utf8', env });
  assert.equal(res3.status, 0, res3.stderr);
  assert.equal(fs.existsSync(pwn), false);
});

// ============================================================================
// 3. install.sh & uninstall.sh
// ============================================================================

const FXAC_FILES = [
  'program/config.js',
  'program/defaults/pref/config-prefs.js',
  'profile/chrome/utils/boot.sys.mjs',
  'profile/chrome/utils/chrome.manifest',
  'profile/chrome/utils/fs.sys.mjs',
  'profile/chrome/utils/module_loader.mjs',
  'profile/chrome/utils/uc_api.sys.mjs',
  'profile/chrome/utils/utils.sys.mjs',
];

function makePinnedRepo(dir) {
  const repo = path.join(dir, 'fxac');
  fs.mkdirSync(repo, { recursive: true });
  const cfg = path.join(dir, 'empty-gitconfig');
  fs.writeFileSync(cfg, '');
  const gitEnv = { PATH: '/usr/bin:/bin:/opt/homebrew/bin', HOME: dir, GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
      { cwd: repo, encoding: 'utf8', env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  const hashes = {};
  for (const rel of FXAC_FILES) {
    const dst = path.join(repo, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const body = `// pin ${rel}\n`;
    fs.writeFileSync(dst, body);
    hashes[rel] = sha256(body);
  }
  git('add', '.');
  git('commit', '-qm', 'pin');
  return { repoUrl: pathToFileURL(repo).href, commit: git('rev-parse', 'HEAD'), hashes };
}

function makeInstallerSandbox(dir, { osMode = 'Darwin', homeSub = 'home', pinned = null } = {}) {
  const fakeApp = path.join(dir, 'app');
  fs.mkdirSync(path.join(fakeApp, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(fakeApp, 'overlay', 'JS'), { recursive: true });
  fs.mkdirSync(path.join(fakeApp, 'overlay', 'CSS'), { recursive: true });
  fs.mkdirSync(path.join(fakeApp, 'overlay', 'resources'), { recursive: true });
  fs.writeFileSync(path.join(fakeApp, 'overlay', 'JS', 'eg-desk-a.uc.js'), '// js\n');
  fs.writeFileSync(path.join(fakeApp, 'overlay', 'CSS', 'eg-desk-a.uc.css'), '/* css */\n');
  fs.writeFileSync(path.join(fakeApp, 'overlay', 'resources', 'a.txt'), 'ok\n');

  const fakeHome = path.join(dir, homeSub);
  fs.mkdirSync(fakeHome, { recursive: true, mode: 0o700 });
  const appInstall = osMode === 'Darwin'
    ? path.join(fakeHome, 'Applications', 'Firefox.app', 'Contents', 'Resources')
    : path.join(dir, 'linux-ff');
  const profilesRoot = osMode === 'Darwin'
    ? path.join(fakeHome, 'Library', 'Application Support', 'Firefox', 'Profiles')
    : path.join(fakeHome, '.mozilla', 'firefox');
  const noSys = path.join(dir, 'no-sys-ff');
  const patch = (s) => {
    let out = s.replaceAll('"/Applications/Firefox.app/Contents/Resources"', `"${noSys}"`);
    if (osMode === 'Linux') {
      out = out.replaceAll('/usr/lib/firefox', appInstall)
        .replaceAll('/opt/firefox', path.join(dir, 'no-opt'))
        .replaceAll('/usr/lib64/firefox', path.join(dir, 'no-lib64'));
    }
    return out;
  };
  let instSrc = patch(fs.readFileSync(path.join(HERE, 'install.sh'), 'utf8'));
  if (pinned) {
    instSrc = instSrc.replace(/^FXAC_COMMIT="[0-9a-f]{40}".*$/m, `FXAC_COMMIT="${pinned.commit}"`);
    const table = FXAC_FILES.map((r) => `${r} ${pinned.hashes[r]}`).join('\n');
    instSrc = instSrc.replace(/^FXAC_SHA256="\n[\s\S]*?\n"$/m, `FXAC_SHA256="\n${table}\n"`);
  }
  const installCopy = path.join(fakeApp, 'scripts', 'install.sh');
  const uninstallCopy = path.join(fakeApp, 'scripts', 'uninstall.sh');
  writeExecutable(installCopy, instSrc);
  writeExecutable(uninstallCopy, patch(fs.readFileSync(path.join(HERE, 'uninstall.sh'), 'utf8')));

  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'uname'), `#!/bin/sh\necho ${osMode}\n`);
  writeExecutable(path.join(bin, 'dscl'), `#!/bin/sh\nprintf 'NFSHomeDirectory: %s\\n' ${shQuote(fakeHome)}\n`);
  writeExecutable(path.join(bin, 'getent'), `#!/bin/sh\nprintf 'u:x:1:1::%s:/bin/sh\\n' ${shQuote(fakeHome)}\n`);
  writeExecutable(path.join(bin, 'chown'), '#!/bin/sh\nexit 0\n');
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: fakeHome, TMPDIR: dir, SUDO_USER: 'sandboxuser' };
  return { fakeHome, appInstall, profilesRoot, installCopy, uninstallCopy, env };
}

test('3a. install.sh refuses symlinked Firefox ancestor & ext:: remote helper URL before touching outside files', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-inst-');
  const pinned = makePinnedRepo(dir);
  const sb = makeInstallerSandbox(dir, { osMode: 'Darwin', pinned });
  fs.mkdirSync(sb.appInstall, { recursive: true });
  const outside = path.join(dir, 'outside-ff');
  const outsideProf = path.join(outside, 'Profiles', 'abc.default-release');
  fs.mkdirSync(outsideProf, { recursive: true });
  fs.mkdirSync(path.join(sb.fakeHome, 'Library', 'Application Support'), { recursive: true });
  fs.symlinkSync(outside, path.join(sb.fakeHome, 'Library', 'Application Support', 'Firefox'));

  const res = spawnSync('/bin/bash', [sb.installCopy], {
    encoding: 'utf8', env: { ...sb.env, EGDESK_FX_AUTOCONFIG_URL: pinned.repoUrl },
  });
  assert.notEqual(res.status, 0);
  assert.equal(fs.existsSync(path.join(outsideProf, 'chrome')), false);

  // ext:: URL rejected before invoking git
  const bin2 = path.join(dir, 'bin-ext');
  const gitRan = path.join(dir, 'git-ran');
  writeExecutable(path.join(bin2, 'git'), `#!/bin/sh\ntouch ${shQuote(gitRan)}\nexit 99\n`);
  const extRes = spawnSync('/bin/bash', [path.join(HERE, 'install.sh'), '--check-loader'], {
    encoding: 'utf8',
    env: { PATH: `${bin2}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir, EGDESK_FX_AUTOCONFIG_URL: 'ext::sh -c id' },
  });
  assert.notEqual(extRes.status, 0);
  assert.equal(fs.existsSync(gitRan), false);
});

test('3b. uninstall.sh refuses symlinked ancestor (macOS & Linux) without deleting outside files or app config.js', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-uninst-');
  for (const osMode of ['Darwin', 'Linux']) {
    const sub = path.join(dir, osMode);
    fs.mkdirSync(sub);
    const sb = makeInstallerSandbox(sub, { osMode });
    fs.mkdirSync(sb.appInstall, { recursive: true });
    fs.writeFileSync(path.join(sb.appInstall, 'config.js'), 'KEEP_APP');
    const outside = path.join(sub, 'outside');
    const utils = osMode === 'Darwin'
      ? path.join(outside, 'Profiles', 'abc.default-release', 'chrome', 'utils')
      : path.join(outside, 'firefox', 'abc.default-release', 'chrome', 'utils');
    fs.mkdirSync(utils, { recursive: true });
    const victim = path.join(utils, 'keep.txt');
    fs.writeFileSync(victim, 'KEEP_VICTIM');
    if (osMode === 'Darwin') {
      fs.mkdirSync(path.join(sb.fakeHome, 'Library', 'Application Support'), { recursive: true });
      fs.symlinkSync(outside, path.join(sb.fakeHome, 'Library', 'Application Support', 'Firefox'));
    } else {
      fs.symlinkSync(outside, path.join(sb.fakeHome, '.mozilla'));
    }
    const res = spawnSync('/bin/bash', [sb.uninstallCopy], { encoding: 'utf8', env: sb.env });
    assert.notEqual(res.status, 0, `${osMode}: must refuse symlinked ancestor`);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP_VICTIM');
    assert.equal(fs.readFileSync(path.join(sb.appInstall, 'config.js'), 'utf8'), 'KEEP_APP');
  }
});

// ============================================================================
// 4. build-*.sh & run-macos-gesture-helper.sh
// ============================================================================

test('4. build-screen-recorder, build-trackpad-three-finger, build-posix-file-helper & run-macos-gesture-helper refuse symlink ancestors', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-bld-');
  const bin = path.join(dir, 'bin');
  const swiftRan = path.join(dir, 'swift-ran');
  writeExecutable(path.join(bin, 'swiftc'), `#!/bin/sh
touch ${shQuote(swiftRan)}
while [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then echo OK > "$2"; exit 0; fi; shift; done
`);
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir };
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  const symParent = path.join(dir, 'sym-parent');
  fs.symlinkSync(outside, symParent);
  const dangling = path.join(dir, 'dangling');
  fs.symlinkSync(path.join(outside, 'ghost'), dangling);

  for (const name of ['build-screen-recorder.sh', 'build-trackpad-three-finger.sh']) {
    fs.rmSync(swiftRan, { force: true });
    const r1 = spawnSync('/bin/bash', [path.join(HERE, name), path.join(symParent, 'nested', 'bin')], { encoding: 'utf8', env });
    assert.notEqual(r1.status, 0, `${name}: symlink ancestor must fail`);
    assert.equal(fs.existsSync(path.join(outside, 'nested')), false);
    assert.equal(fs.existsSync(swiftRan), false);

    const r2 = spawnSync('/bin/bash', [path.join(HERE, name), `${dangling}/`], { encoding: 'utf8', env });
    assert.notEqual(r2.status, 0, `${name}: trailing-slash dangling symlink must fail`);
    assert.equal(fs.existsSync(swiftRan), false);
  }

  // Symlinked helper ancestor for build-posix-file-helper.sh & run-macos-gesture-helper.sh
  const fakeRepo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(fakeRepo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(fakeRepo, 'helper'), { recursive: true });
  const outPosix = path.join(dir, 'out-posix');
  fs.mkdirSync(outPosix);
  fs.writeFileSync(path.join(outPosix, 'egdesk-file-create.c'), 'int main(){return 0;}\n');
  fs.symlinkSync(outPosix, path.join(fakeRepo, 'helper', 'posix-file-helper'));
  fs.copyFileSync(path.join(HERE, 'build-posix-file-helper.sh'), path.join(fakeRepo, 'scripts', 'build-posix-file-helper.sh'));

  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n');
  const fakeCc = path.join(dir, 'cc');
  writeExecutable(fakeCc, '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then echo X > "$2"; exit 0; fi; shift; done\n');
  const rPosix = spawnSync('/bin/sh', [path.join(fakeRepo, 'scripts', 'build-posix-file-helper.sh')], {
    encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, CC: fakeCc },
  });
  assert.notEqual(rPosix.status, 0);
  assert.equal(fs.existsSync(path.join(outPosix, 'build')), false);

  const outGest = path.join(dir, 'out-gest');
  fs.mkdirSync(outGest);
  fs.writeFileSync(path.join(outGest, 'egdesk_gesture_helper.m'), '// stub\n');
  fs.symlinkSync(outGest, path.join(fakeRepo, 'helper', 'macos-gesture-helper'));
  fs.copyFileSync(path.join(HERE, 'run-macos-gesture-helper.sh'), path.join(fakeRepo, 'scripts', 'run-macos-gesture-helper.sh'));
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
  writeExecutable(path.join(bin, 'clang'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then printf "#!/bin/sh\\nexit 0\\n" > "$2"; exit 0; fi; shift; done\n');
  const rGest = spawnSync('/bin/bash', [path.join(fakeRepo, 'scripts', 'run-macos-gesture-helper.sh')], {
    encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` },
  });
  assert.notEqual(rGest.status, 0);
  assert.equal(fs.existsSync(path.join(outGest, '.build')), false);
});

// ============================================================================
// 5. setup.sh
// ============================================================================

test('5. setup.sh refuses symlinked ~/.claude on --edit, symlinked references/ on --remove, and handles glob chars & CDPATH', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-setup-');
  const work = path.join(dir, 'My [EG] Desk');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(work, 'references'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const script = path.join(work, 'setup.sh');
  fs.copyFileSync(path.join(REPO_ROOT, 'setup.sh'), script);
  fs.chmodSync(script, 0o700);

  // Symlinked ~/.claude in --edit
  const outClaude = path.join(dir, 'out-claude');
  fs.mkdirSync(outClaude);
  const outReg = path.join(outClaude, 'eg-library.tsv');
  fs.writeFileSync(outReg, '\tmydocs\tdocs\told\tolddesc\n');
  fs.symlinkSync(outClaude, path.join(home, '.claude'));
  fs.writeFileSync(path.join(work, 'references', 'project-refs.txt'), 'mydocs\n');
  const rEdit = spawnSync('/bin/bash', [script, '--edit', 'mydocs', '--desc', 'PWNED'], {
    cwd: work, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home },
  });
  assert.notEqual(rEdit.status, 0);
  assert.match(fs.readFileSync(outReg, 'utf8'), /olddesc/);

  // Symlinked references/ in --remove
  fs.unlinkSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude', 'eg-library.tsv'), '\tgoodref\tdocs\tt\td\n');
  fs.rmSync(path.join(work, 'references'), { recursive: true, force: true });
  const outRef = path.join(dir, 'out-ref');
  fs.mkdirSync(outRef);
  const outRefs = path.join(outRef, 'project-refs.txt');
  fs.writeFileSync(outRefs, 'goodref\n');
  fs.symlinkSync(outRef, path.join(work, 'references'));
  const rRem = spawnSync('/bin/bash', [script, '--remove', 'goodref'], {
    cwd: work, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home },
  });
  assert.notEqual(rRem.status, 0);
  assert.equal(fs.readFileSync(outRefs, 'utf8'), 'goodref\n');

  // Glob chars [EG] in path + CDPATH set
  fs.unlinkSync(path.join(work, 'references'));
  fs.mkdirSync(path.join(work, 'references', 'mygit', '.git'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'eg-library.tsv'), 'https://github.com/o/r.git\tmygit\tgit\tt\td\n');
  fs.writeFileSync(path.join(work, 'references', 'project-refs.txt'), 'mygit\n');
  const rChk = spawnSync('/bin/bash', [script, '--check'], {
    cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home, CDPATH: dir },
  });
  assert.equal(rChk.status, 0, rChk.stderr);
  assert.equal(rChk.stdout.includes('is not in project-refs.txt'), false, rChk.stdout);
});

// ============================================================================
// 6. egdesk-brief-cli.mjs
// ============================================================================

test('6. egdesk-brief-cli.mjs blocks SSRF URLs/bad env ports, symlink ancestors, deep JSON, TTY hang & redacts secrets', async (t) => {
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; throw new Error('must not fetch'); };
  for (const badUrl of [
    'http://169.254.169.254',
    'http://evil.com:39218',
    'http://127.0.0.1@evil.com:39218',
    'http://[::1]@evil.com:39218',
    'http://user:supersecret99@evil.com:39218',
  ]) {
    const err = makeCapture();
    assert.equal(await runBriefCli(['health', '--url', badUrl], {
      stdout: makeCapture().stream, stderr: err.stream, fetchImpl, env: {},
    }), 1);
    assert.equal(err.text().includes('supersecret99'), false);

    const errEnv = makeCapture();
    assert.equal(await runBriefCli(['health'], {
      stdout: makeCapture().stream, stderr: errEnv.stream, fetchImpl, env: { EGDESK_BRIDGE_URL: badUrl },
    }), 1);
    assert.equal(errEnv.text().includes('supersecret99'), false);
  }
  assert.equal(await runBriefCli(['health'], {
    stdout: makeCapture().stream, stderr: makeCapture().stream, fetchImpl, env: { EGDESK_BRIDGE_PORT: 'http://evil.com' },
  }), 1);
  assert.equal(fetches, 0);

  // Symlink ancestors on --out and --file
  const dir = makeTemp(t, 'egd-au-cli-');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.json'), '{"title":"X","blocks":[{"type":"hero","headline":"h"}]}');
  fs.writeFileSync(path.join(outside, 'existing.json'), '{"keep":true}');
  const symDir = path.join(dir, 'sym-dir');
  fs.symlinkSync(outside, symDir);

  assert.equal(await runBriefCli(['setup', '--install', '--apply', '--out', path.join(symDir, 'nested', 'mcp.json')], {
    stdout: makeCapture().stream, stderr: makeCapture().stream,
  }), 1);
  assert.equal(fs.existsSync(path.join(outside, 'nested')), false);

  assert.equal(await runBriefCli(['setup', '--install', '--apply', '--out', path.join(symDir, 'existing.json')], {
    stdout: makeCapture().stream, stderr: makeCapture().stream,
  }), 1);
  assert.equal(fs.readFileSync(path.join(outside, 'existing.json'), 'utf8'), '{"keep":true}');

  assert.equal(await runBriefCli(['present', '--file', path.join(symDir, 'secret.json'), '--dry-run'], {
    stdout: makeCapture().stream, stderr: makeCapture().stream,
  }), 1);

  // Deep JSON rejected cleanly
  const deepIn = new PassThrough();
  deepIn.end('{"a":'.repeat(200) + '1' + '}'.repeat(200));
  const errDeep = makeCapture();
  assert.equal(await runBriefCli(['present', '--stdin', '--dry-run'], {
    stdin: deepIn, stdout: makeCapture().stream, stderr: errDeep.stream,
  }), 1);
  assert.match(errDeep.text(), /nesting depth/i);

  // Secret redaction
  const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sigsecret999999';
  const masked = redactCliSecrets(`jwt=${jwt} x-api-key: keysecret12345 token=toksecret67890 http://u:pwsecret321@127.0.0.1:39218`);
  assert.equal(masked.includes('sigsecret999999'), false);
  assert.equal(masked.includes('keysecret12345'), false);
  assert.equal(masked.includes('toksecret67890'), false);
  assert.equal(masked.includes('pwsecret321'), false);

  // TTY stdin guard
  const fakeTty = { isTTY: true, [Symbol.asyncIterator]() { throw new Error('must not iterate TTY'); } };
  assert.equal(await runBriefCli(['present', '--stdin', '--dry-run'], {
    stdin: fakeTty, stdout: makeCapture().stream, stderr: makeCapture().stream,
  }), 1);
});

// ============================================================================
// 7. validate-capability-scenarios.mjs & validate-design-closure.mjs
// ============================================================================

test('7. root doc validators refuse symlinked primary documents escaping repo root & directory targets cleanly', (t) => {
  const dir = makeTemp(t, 'egd-au-val-');
  const repo = path.join(dir, 'repo');
  const outside = path.join(dir, 'outside.md');
  fs.writeFileSync(outside, '# Outside\n');
  fs.mkdirSync(path.join(repo, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs', 'references', 'design-synthesis'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs', 'codex'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'ideas', 'confirmed'), { recursive: true });

  fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'validate-capability-scenarios.mjs'), path.join(repo, 'scripts', 'validate-capability-scenarios.mjs'));
  fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'validate-design-closure.mjs'), path.join(repo, 'scripts', 'validate-design-closure.mjs'));

  const capDoc = path.join(repo, 'docs', 'references', 'design-synthesis', 'egdesk-capability-scenario-connected-agent-work.md');
  fs.symlinkSync(outside, capDoc);
  const rCap = spawnSync(process.execPath, [path.join(repo, 'scripts', 'validate-capability-scenarios.mjs')], { encoding: 'utf8' });
  assert.equal(rCap.status, 1);
  assert.ok(JSON.parse(rCap.stdout).failures.some((f) => /escapes repository root/.test(f)));

  fs.unlinkSync(capDoc);
  fs.mkdirSync(capDoc);
  const rCapDir = spawnSync(process.execPath, [path.join(repo, 'scripts', 'validate-capability-scenarios.mjs')], { encoding: 'utf8' });
  assert.equal(rCapDir.status, 1);
  assert.ok(JSON.parse(rCapDir.stdout).failures.some((f) => /not a regular file/.test(f)));

  fs.symlinkSync(outside, path.join(repo, 'docs', 'codex', 'egdesk-product-documentation-governance.md'));
  fs.writeFileSync(path.join(repo, 'docs', 'codex', 'egdesk-product-interaction-trace-atlas-editorial-ledger.md'), '');
  fs.writeFileSync(path.join(repo, 'docs', 'references', 'design-synthesis', 'egdesk-ux-realization-proposals.md'), '');
  fs.writeFileSync(path.join(repo, 'ideas', 'confirmed', 'EGDESK_INTERACTION_AND_ORCHESTRATION_CONTRACT.md'), '');
  fs.writeFileSync(path.join(repo, 'ideas', 'confirmed', 'EGDESK_PRODUCT_INTERACTION_TRACE_ATLAS.md'), '');
  const rDc = spawnSync(process.execPath, [path.join(repo, 'scripts', 'validate-design-closure.mjs')], { encoding: 'utf8' });
  assert.equal(rDc.status, 1);
  const dcErr = JSON.parse(rDc.stderr.trim() || rDc.stdout.trim());
  assert.ok(dcErr.failures.some((f) => /escapes repository root/.test(f)));
});

// ============================================================================
// 8. mrun.py & scripts/dev.mjs
// ============================================================================

test('8a. mrun.py rejects symlinked scripts in load_script and exits non-zero on Marionette errors', async (t) => {
  const dir = makeTemp(t, 'egd-au-mrun-');
  const target = path.join(dir, 'target.js');
  const link = path.join(dir, 'link.js');
  fs.writeFileSync(target, 'return 1;\n');
  fs.symlinkSync(target, link);

  const symProbe = spawnSync(PYTHON_BIN, ['-c', `
import sys
sys.path.insert(0, sys.argv[1])
import mrun
try:
    mrun.load_script(sys.argv[2])
    sys.exit(99)
except ValueError:
    print('OK')
`, REPO_ROOT, link], { encoding: 'utf8', env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(symProbe.status, 0, symProbe.stderr);
  assert.match(symProbe.stdout, /OK/);

  // Ephemeral mock Marionette server returning ExecuteScript error
  const srv = net.createServer((sock) => {
    const send = (obj) => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      sock.write(`${b.length}:${b.toString('utf8')}`);
    };
    send({ applicationType: 'gecko', marionetteProtocol: 3 });
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      while (true) {
        const idx = buf.indexOf(':');
        if (idx < 0) break;
        const len = Number(buf.slice(0, idx));
        if (buf.length < idx + 1 + len) break;
        const msg = JSON.parse(buf.slice(idx + 1, idx + 1 + len));
        buf = buf.slice(idx + 1 + len);
        const [, cid, method] = msg;
        if (method === 'WebDriver:NewSession') send([1, cid, null, { sessionId: 's1' }]);
        else if (method === 'Marionette:SetContext') send([1, cid, null, null]);
        else if (method === 'WebDriver:ExecuteScript') send([1, cid, { error: 'javascript error', message: 'boom' }, null]);
        else if (method === 'WebDriver:DeleteSession') send([1, cid, null, null]);
      }
    });
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));

  const errRes = await new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, ['-c', `
import sys
sys.path.insert(0, sys.argv[1])
import mrun
mrun.PORT = int(sys.argv[2])
sys.argv = ['mrun.py', 'throw 1;']
mrun.main()
`, REPO_ROOT, String(srv.address().port)], {
      env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.once('error', reject);
    child.once('exit', (status) => resolve({ status, stdout, stderr }));
  });
  assert.notEqual(errRes.status, 0);
  assert.match(errRes.stderr, /javascript error/);
});

test('8b. scripts/dev.mjs detects vite/tsc readiness across split stdout chunks and shuts down cleanly', POSIX, async (t) => {
  const dir = makeTemp(t, 'egd-au-dev-');
  const bin = path.join(dir, 'bin');
  const launched = path.join(dir, 'electron-launched');
  writeExecutable(path.join(bin, 'npx'), `#!/bin/sh
case "$1" in
  vite) printf '  Loc'; sleep 0.05; printf 'al: http://127.0.0.1:5173/\\n'; exec sleep 30 ;;
  tsc)  printf 'Found 0 errors. '; sleep 0.05; printf 'Watching for file changes.\\n'; exec sleep 30 ;;
  electron) touch ${shQuote(launched)}; exec sleep 30 ;;
esac
exit 0
`);
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'dev.mjs')], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  for (let i = 0; i < 40 && !fs.existsSync(launched); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(launched), true, 'dev.mjs must launch electron across split stdout chunks');
  child.kill('SIGTERM');
  const [code] = await new Promise((resolve) => child.once('exit', (c, s) => resolve([c, s])));
  assert.equal(code, 0);
});

// ============================================================================
// 9. write-userjs.sh, run-firefox-mcp-target.sh, validate-firefox-profile.mjs,
//    install-egdesk-node.mjs, start-verified-team-apps.mjs, run-codex-bridge.sh
// ============================================================================

test('9a. write-userjs.sh, run-firefox-mcp-target.sh & run-codex-bridge.sh resist CDPATH hijack, CRLF pins & semicolon pref duplicates', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-launchers-');

  // write-userjs.sh: semicolon-containing managed pref deduplicated under Korean NFD + space path + CDPATH
  const prof = path.join(dir, `${'한글 프로필'.normalize('NFD')} My Desk`);
  fs.mkdirSync(prof, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(prof, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  fs.writeFileSync(path.join(prof, 'user.js'), 'user_pref("app.update.url", "https://example.invalid/a;b");\nuser_pref("keep.me", 1);\n', { mode: 0o600 });
  const rUjs = spawnSync('/bin/bash', [path.join(HERE, 'write-userjs.sh')], {
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, CDPATH: dir, EGDESK_FIREFOX_PROFILE: prof, EGDESK_FIREFOX_MODE: 'normal' },
  });
  assert.equal(rUjs.status, 0, rUjs.stderr);
  const ujsOut = fs.readFileSync(path.join(prof, 'user.js'), 'utf8');
  assert.equal((ujsOut.match(/user_pref\("app\.update\.url"/g) || []).length, 1);
  assert.match(ujsOut, /user_pref\("keep\.me", 1\);/);

  // run-firefox-mcp-target.sh: relative invocation with hostile CDPATH decoy must NOT hijack SCRIPT_DIR
  const home = path.join(dir, 'home');
  const leaf = `${'한글'.normalize('NFD')} profile 1`;
  const prof2 = path.join(home, 'Library', 'Application Support', 'Firefox', 'Profiles', leaf);
  const localCache = path.join(home, 'Library', 'Caches', 'Firefox', 'Profiles', leaf, 'startupCache');
  fs.mkdirSync(prof2, { recursive: true, mode: 0o700 });
  fs.mkdirSync(localCache, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(localCache, 'stale.bin'), 'stale');
  fs.writeFileSync(path.join(prof2, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const decoy = path.join(dir, 'decoy');
  fs.mkdirSync(path.join(decoy, 'scripts'), { recursive: true });
  const hijacked = path.join(dir, 'hijacked');
  writeExecutable(path.join(decoy, 'scripts', 'write-userjs.sh'), `#!/bin/sh\ntouch ${shQuote(hijacked)}\nexit 99\n`);
  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'node'), `#!/bin/sh
case "$1" in
  */helper/egdesk-ontology-http.mjs)
    case "$2" in --check-existing-bridge) echo compatible; exit 0 ;; --prepare-profile) exit 0 ;; esac ;;
  */scripts/validate-firefox-profile.mjs|*/helper/egdesk-bridge-build.mjs|-) exec ${shQuote(process.execPath)} "$@" ;;
esac
exit 97
`);
  writeExecutable(path.join(bin, 'defaults'), '#!/bin/sh\nexit 0\n');
  const fakeFirefox = path.join(dir, 'fake-firefox');
  writeExecutable(fakeFirefox, '#!/bin/sh\nexit 0\n');
  const rFf = spawnSync('/bin/bash', ['scripts/run-firefox-mcp-target.sh', '--normal', 'about:blank'], {
    cwd: APP_ROOT,
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: dir, CDPATH: decoy, EGDESK_FIREFOX_PROFILE: prof2, EGDESK_FIREFOX_BIN: fakeFirefox, EGDESK_ALLOW_FIREFOX_AUTO_UPDATE: '1' },
  });
  assert.equal(fs.existsSync(hijacked), false);
  assert.equal(rFf.status, 0, rFf.stderr);
  assert.equal(fs.existsSync(localCache), false);

  // run-codex-bridge.sh: CRLF .node-version + CDPATH
  const bridgeRoot = path.join(dir, 'bridge-root');
  fs.mkdirSync(path.join(bridgeRoot, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(bridgeRoot, 'helper'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'run-codex-bridge.sh'), path.join(bridgeRoot, 'scripts', 'run-codex-bridge.sh'));
  fs.copyFileSync(path.join(APP_ROOT, 'helper', 'egdesk-sqlite-runtime.mjs'), path.join(bridgeRoot, 'helper', 'egdesk-sqlite-runtime.mjs'));
  const ver = fs.readFileSync(path.join(APP_ROOT, '.node-version'), 'utf8').trim();
  fs.writeFileSync(path.join(bridgeRoot, '.node-version'), `${ver}\r\n`);
  fs.writeFileSync(path.join(bridgeRoot, 'helper', 'codex-bridge-server.mjs'), 'process.exit(0);\n');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const osName = process.platform === 'darwin' ? 'darwin' : 'linux';
  const rtBin = path.join(bridgeRoot, '.tmp', 'node-runtime', `node-v${ver}-${osName}-${arch}`, 'bin', 'node');
  fs.mkdirSync(path.dirname(rtBin), { recursive: true });
  fs.symlinkSync(process.execPath, rtBin);
  const rCb = spawnSync('/bin/bash', ['scripts/run-codex-bridge.sh'], {
    cwd: bridgeRoot, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', CDPATH: decoy, EGDESK_DATA_DIR: path.join(dir, 'bridge-data') },
  });
  assert.equal(rCb.status, 0, rCb.stderr);
});

test('9b. validate-firefox-profile, install-egdesk-node & start-verified-team-apps enforce containment, URL allowlist & control-char checks', POSIX, (t) => {
  const dir = makeTemp(t, 'egd-au-nodeutils-');

  // validate-firefox-profile: survives non-existent HOME env & rejects oversized marker without reading
  const prof = path.join(dir, 'marked-prof');
  fs.mkdirSync(prof, { mode: 0o700 });
  fs.writeFileSync(path.join(prof, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const rVfp = spawnSync(process.execPath, [path.join(HERE, 'validate-firefox-profile.mjs'), prof], {
    encoding: 'utf8', env: { PATH: process.env.PATH, HOME: path.join(dir, 'nonexistent-home') },
  });
  assert.equal(rVfp.status, 0, rVfp.stderr);
  assert.equal(rVfp.stdout.trim(), prof);

  fs.writeFileSync(path.join(prof, '.egdesk-dedicated-firefox-profile'), 'X'.repeat(4096), { mode: 0o600 });
  assert.throws(() => validateFirefoxProfile(prof), /Unsafe Firefox profile/);

  // install-egdesk-node: URL allowlist + tar symlink escape rejection vs internal relative symlink acceptance
  for (const bad of ['http://nodejs.org/dist/v24.22.1/x.tar.gz', 'https://evil.com/dist/v24.22.1/x.tar.gz', 'https://u:p@nodejs.org/dist/v24.22.1/x.tar.gz']) {
    assert.throws(() => assertOfficialNodeUrl(bad), /non-official/i);
  }
  assert.equal(assertOfficialNodeUrl('https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-arm64.tar.gz'), 'https://nodejs.org/dist/v24.22.1/node-v24.22.1-darwin-arm64.tar.gz');

  const rootName = 'node-v24.22.1-darwin-arm64';
  const goodSrc = path.join(dir, 'tar-good');
  fs.mkdirSync(path.join(goodSrc, rootName, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(goodSrc, rootName, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(goodSrc, rootName, 'lib', 'a.js'), 'ok\n');
  fs.symlinkSync('../lib/a.js', path.join(goodSrc, rootName, 'bin', 'npm'));
  const goodTar = path.join(dir, 'good.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', goodTar, '-C', goodSrc, rootName]).status, 0);
  assert.doesNotThrow(() => validateArchiveEntries(goodTar, rootName));

  const badSrc = path.join(dir, 'tar-bad');
  fs.mkdirSync(path.join(badSrc, rootName, 'bin'), { recursive: true });
  fs.symlinkSync('../../../../outside/pwn', path.join(badSrc, rootName, 'bin', 'escape'));
  const badTar = path.join(dir, 'bad.tar.gz');
  assert.equal(spawnSync('tar', ['-czf', badTar, '-C', badSrc, rootName]).status, 0);
  assert.throws(() => validateArchiveEntries(badTar, rootName), /escaped expected root/i);

  // start-verified-team-apps: rejects CR/LF in descriptor path before spawning worker
  const rTeam = spawnSync(process.execPath, [path.join(HERE, 'start-verified-team-apps.mjs'), '/private/tmp/bad\nname'], {
    encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  assert.notEqual(rTeam.status, 0);
  assert.match(rTeam.stderr, /usage:/i);
});
