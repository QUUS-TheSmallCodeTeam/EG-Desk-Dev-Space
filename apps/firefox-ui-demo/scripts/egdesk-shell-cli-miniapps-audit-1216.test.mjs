// 임시 이름(승인 대기): Round 20261216 Lane shell-cli-miniapps-audit-1216 regression suite.
// Pure-Node + isolated temp-dir shell tests (zero Firefox launches, zero real profile access).
// Every test below is verified to FAIL on unpatched base commit 0154c0ac and PASS after fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installPinnedNode, nodeDistribution } from './install-egdesk-node.mjs';
import { prepareQaFirefox, qaAutomationPorts } from './run-firefox-mcp-target.mjs';
import { bootstrapQaProfile, canonicalTempRoot, LOADER_FILES } from './egdesk-chat-qa-profile.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';
import {
  exportGraphToSeed,
  loadGraph,
  nodeToMarkdown,
  writeSeedExport,
} from './egdesk-ontology-seed-export.mjs';
import { runSeedImport, seedFolderHash } from './egdesk-ontology-seed-import.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { main as membrainBatchMain, parseArgs as parseMembrainArgs } from './egdesk-membrain-batch.mjs';
import { PINNED_NODE_VERSION, pinnedNodeExecutable } from '../helper/egdesk-node-runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SEED_PATH = path.join(APP_DIR, 'overlay/resources/ontology/graph.json');
const POSIX = { skip: process.platform === 'win32' };

function makeTemp(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o700 });
}

function shQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

// =========================================================================
// 1. scripts/install.sh
// =========================================================================

test('1.1 install.sh: rejects shell-metacharacter SUDO_USER without eval RCE on Linux fallback', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-inst1-');
  const bin = path.join(dir, 'bin');
  const pwned = path.join(dir, 'pwned');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n');
  // Ensure getent is absent (macOS has none; shadow it if present on Linux)
  const cleanPath = `${bin}:/usr/bin:/bin`;
  const res = spawnSync('/bin/bash', [path.join(HERE, 'install.sh')], {
    encoding: 'utf8',
    env: {
      PATH: cleanPath,
      HOME: dir,
      TMPDIR: dir,
      SUDO_USER: `$(touch ${pwned})`,
    },
  });
  assert.notEqual(res.status, 0);
  assert.equal(fs.existsSync(pwned), false, 'install.sh must never execute commands from SUDO_USER via eval');
  assert.doesNotMatch(fs.readFileSync(path.join(HERE, 'install.sh'), 'utf8'), /\beval\b/);
});

test('1.2 install.sh: rejects extra CLI args and leading-dash EGDESK_FX_AUTOCONFIG_URL before invoking git', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-inst2-');
  const bin = path.join(dir, 'bin');
  const gitMarker = path.join(dir, 'git-called');
  writeExecutable(path.join(bin, 'git'), `#!/bin/sh\ntouch ${shQuote(gitMarker)}\nexit 99\n`);
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir };

  const extraArg = spawnSync('/bin/bash', [path.join(HERE, 'install.sh'), '--check-loader', 'unexpected'], {
    encoding: 'utf8',
    env,
  });
  assert.notEqual(extraArg.status, 0, 'extra positional argument after --check-loader must fail');
  assert.equal(fs.existsSync(gitMarker), false, 'git must not run when extra CLI args are passed');

  const dashUrl = spawnSync('/bin/bash', [path.join(HERE, 'install.sh'), '--check-loader'], {
    encoding: 'utf8',
    env: { ...env, EGDESK_FX_AUTOCONFIG_URL: '--upload-pack=evil' },
  });
  assert.notEqual(dashUrl.status, 0, 'leading-dash EGDESK_FX_AUTOCONFIG_URL must fail');
  assert.equal(fs.existsSync(gitMarker), false, 'git must not run for leading-dash URL');
});

test('1.3 install.sh: refuses symlinked profile and symlinked chrome/userChrome.css without clobbering target', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-inst3-');
  const fakeApp = path.join(dir, 'app');
  const fakeScripts = path.join(fakeApp, 'scripts');
  const fakeOverlay = path.join(fakeApp, 'overlay');
  fs.mkdirSync(path.join(fakeOverlay, 'JS'), { recursive: true });
  fs.mkdirSync(path.join(fakeOverlay, 'CSS'), { recursive: true });
  fs.mkdirSync(path.join(fakeOverlay, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(fakeOverlay, 'JS', 'eg-desk-test.uc.js'), '// js\n');
  fs.writeFileSync(path.join(fakeOverlay, 'CSS', 'eg-desk-test.uc.css'), '/* css */\n');
  fs.writeFileSync(path.join(fakeOverlay, 'resources', 'data.txt'), 'ok\n');

  const ffInstall = path.join(dir, 'ff-resources');
  fs.mkdirSync(ffInstall, { recursive: true });
  const fakeHome = path.join(dir, 'home');
  const profilesRoot = path.join(fakeHome, 'Library', 'Application Support', 'Firefox', 'Profiles');
  const realProfile = path.join(profilesRoot, 'abc123.default-release');
  fs.mkdirSync(path.join(realProfile, 'chrome'), { recursive: true });

  const victim = path.join(dir, 'victim.txt');
  fs.writeFileSync(victim, 'DO_NOT_OVERWRITE');
  fs.symlinkSync(victim, path.join(realProfile, 'chrome', 'userChrome.css'));

  // Sandboxed copy of install.sh pointing ONLY at temp ffInstall (never touches /Applications)
  const scriptCopy = path.join(fakeScripts, 'install.sh');
  fs.mkdirSync(fakeScripts, { recursive: true });
  const src = fs.readFileSync(path.join(HERE, 'install.sh'), 'utf8')
    .replaceAll('/Applications/Firefox.app/Contents/Resources', ffInstall)
    .replace('fetch_pinned_loader "$TMP_CLONE"\nverify_pinned_loader "$TMP_CLONE"', 'mkdir -p "$TMP_CLONE/program/defaults/pref" "$TMP_CLONE/profile/chrome/utils"\ntouch "$TMP_CLONE/program/config.js" "$TMP_CLONE/program/defaults/pref/config-prefs.js" "$TMP_CLONE/profile/chrome/utils/boot.sys.mjs"');
  writeExecutable(scriptCopy, src);

  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
  writeExecutable(path.join(bin, 'dscl'), `#!/bin/sh\nprintf 'NFSHomeDirectory: %s\\n' ${shQuote(fakeHome)}\n`);
  writeExecutable(path.join(bin, 'chown'), '#!/bin/sh\nexit 0\n');

  const res = spawnSync('/bin/bash', [scriptCopy], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: fakeHome, TMPDIR: dir, SUDO_USER: 'testuser' },
  });
  assert.notEqual(res.status, 0, 'install.sh must refuse symlinked chrome/userChrome.css');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'DO_NOT_OVERWRITE', 'symlink target must remain untouched');
});

// =========================================================================
// 2. scripts/uninstall.sh
// =========================================================================

test('2.1 uninstall.sh: rejects shell-metacharacter SUDO_USER without eval RCE on Linux fallback', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-uninst1-');
  const bin = path.join(dir, 'bin');
  const pwned = path.join(dir, 'pwned');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n');
  const res = spawnSync('/bin/bash', [path.join(HERE, 'uninstall.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: dir,
      TMPDIR: dir,
      SUDO_USER: `$(touch ${pwned})`,
    },
  });
  assert.notEqual(res.status, 0);
  assert.equal(fs.existsSync(pwned), false, 'uninstall.sh must never execute commands from SUDO_USER via eval');
  assert.doesNotMatch(fs.readFileSync(path.join(HERE, 'uninstall.sh'), 'utf8'), /\beval\b/);
});

test('2.2 uninstall.sh: refuses symlinked chrome dir and symlinked profile without deleting outside files', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-uninst2-');
  const ffInstall = path.join(dir, 'ff-resources');
  fs.mkdirSync(path.join(ffInstall, 'defaults', 'pref'), { recursive: true });
  const fakeHome = path.join(dir, 'home');
  const profilesRoot = path.join(fakeHome, 'Library', 'Application Support', 'Firefox', 'Profiles');
  const realProfile = path.join(profilesRoot, 'abc123.default-release');
  fs.mkdirSync(realProfile, { recursive: true });

  const outsideDir = path.join(dir, 'outside-chrome');
  fs.mkdirSync(path.join(outsideDir, 'utils'), { recursive: true });
  const victim = path.join(outsideDir, 'utils', 'keep.txt');
  fs.writeFileSync(victim, 'KEEP_ME');
  fs.symlinkSync(outsideDir, path.join(realProfile, 'chrome'));

  const scriptCopy = path.join(dir, 'uninstall.sh');
  const src = fs.readFileSync(path.join(HERE, 'uninstall.sh'), 'utf8')
    .replaceAll('/Applications/Firefox.app/Contents/Resources', ffInstall);
  writeExecutable(scriptCopy, src);

  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
  writeExecutable(path.join(bin, 'dscl'), `#!/bin/sh\nprintf 'NFSHomeDirectory: %s\\n' ${shQuote(fakeHome)}\n`);

  const res = spawnSync('/bin/bash', [scriptCopy], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: fakeHome, TMPDIR: dir, SUDO_USER: 'testuser' },
  });
  assert.notEqual(res.status, 0, 'uninstall.sh must refuse symlinked chrome dir');
  assert.equal(fs.existsSync(victim), true, 'victim file outside profile must never be deleted');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP_ME');
});

// =========================================================================
// 3. scripts/run-codex-bridge.sh
// =========================================================================

function makeBridgeFixture(t, bridgeJs) {
  const root = makeTemp(t, 'egd-audit-bridge-');
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'helper'));
  fs.copyFileSync(path.join(HERE, 'run-codex-bridge.sh'), path.join(root, 'scripts', 'run-codex-bridge.sh'));
  fs.copyFileSync(path.join(APP_DIR, 'helper', 'egdesk-sqlite-runtime.mjs'), path.join(root, 'helper', 'egdesk-sqlite-runtime.mjs'));
  fs.writeFileSync(path.join(root, '.node-version'), `${PINNED_NODE_VERSION}\n`);
  fs.writeFileSync(path.join(root, 'helper', 'codex-bridge-server.mjs'), bridgeJs);
  const target = pinnedNodeExecutable({ appRoot: root });
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(process.execPath, target);
  return { root, script: path.join(root, 'scripts', 'run-codex-bridge.sh') };
}

test('3.1 run-codex-bridge.sh: leading-zero 08 env values do not crash bash arithmetic', POSIX, t => {
  const countFile = path.join(makeTemp(t, 'egd-audit-bridge-cnt-'), 'count');
  const fx = makeBridgeFixture(t, `
    import fs from 'node:fs';
    const file = ${JSON.stringify(countFile)};
    const n = fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) + 1 : 1;
    fs.writeFileSync(file, String(n));
    process.exit(n === 1 ? 1 : 0);
  `);
  const res = spawnSync('/bin/bash', [fx.script], {
    encoding: 'utf8',
    timeout: 4500,
    env: {
      PATH: process.env.PATH, EGDESK_DATA_DIR: makeTemp(t, 'egd-audit-bridge-data-'),
      EGDESK_BRIDGE_MAX_RESTARTS: '08',
      EGDESK_BRIDGE_STABLE_SECONDS: '08',
    },
  });
  assert.equal(res.status, 0, `stderr=${res.stderr}`);
  assert.doesNotMatch(res.stderr, /value too great for base/);
  assert.equal(fs.readFileSync(countFile, 'utf8'), '2', 'bridge should have restarted once and exited 0');
});

test('3.2 run-codex-bridge.sh: waits to reap backoff sleep child on SIGTERM instead of exiting early and orphaning it', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-bridge-sig-');
  const bin = path.join(dir, 'bin');
  const sleepExited = path.join(dir, 'sleep-exited');
  // Fake sleep that signals readiness, then takes 120ms to exit on SIGTERM.
  // Unpatched run-codex-bridge.sh has a bare `wait "$child" || true` which returns
  // immediately when SIGTERM interrupts wait, exiting before the child is reaped.
  writeExecutable(path.join(bin, 'sleep'), [
    '#!/bin/sh',
    'sp=""',
    `trap 'if [ -n "$sp" ]; then kill "$sp" 2>/dev/null || true; fi; /bin/sleep 0.12; touch ${shQuote(sleepExited)}; exit 0' TERM`,
    '/bin/sleep 2 &',
    'sp=$!',
    'echo SLEEP_STARTED >&2',
    'wait "$sp"',
    '',
  ].join('\n'));
  const fx = makeBridgeFixture(t, 'process.exit(1);\n');
  const child = spawn('/bin/bash', [fx.script], {
    env: { PATH: `${bin}:${process.env.PATH}`, EGDESK_DATA_DIR: path.join(dir, 'data') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  let stderr = '';
  await new Promise((resolve, reject) => {
    child.stderr.on('data', d => {
      stderr += d;
      if (stderr.includes('SLEEP_STARTED')) resolve();
    });
    child.once('exit', code => reject(new Error(`exited early with ${code}: ${stderr}`)));
  });
  child.kill('SIGTERM');
  const [code, signal] = await new Promise(resolve => child.once('exit', (c, s) => resolve([c, s])));
  assert.equal(signal, null);
  assert.equal(code, 0, `stderr=${stderr}`);
  assert.equal(fs.existsSync(sleepExited), true, 'supervisor must wait for child to exit/reap on SIGTERM before exiting');
});

// =========================================================================
// 4. scripts/run-firefox-mcp-target.sh
// =========================================================================

function setupFakeLauncherEnv(t, { bridgeState = 'compatible' } = {}) {
  const root = makeTemp(t, 'egd-audit-ffsh-');
  const profile = path.join(root, 'profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(profile, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
  writeExecutable(path.join(bin, 'node'), [
    '#!/bin/sh',
    'case "$1" in',
    '  */helper/egdesk-ontology-http.mjs)',
    '    case "$2" in',
    `      --check-existing-bridge) echo ${bridgeState}; exit 0 ;;`,
    '      --prepare-profile) exit 0 ;;',
    '    esac ;;',
    `  */scripts/validate-firefox-profile.mjs|*/helper/egdesk-bridge-build.mjs|-) exec ${shQuote(process.execPath)} "$@" ;;`,
    'esac',
    'echo "unexpected node call: $*" >&2',
    'exit 97',
    '',
  ].join('\n'));
  const argsFile = path.join(root, 'ff-args');
  const pidFile = path.join(root, 'ff-pid');
  const firefox = path.join(root, 'fake-firefox');
  writeExecutable(firefox, `#!/bin/sh\nprintf '%s\\n' "$$" > ${shQuote(pidFile)}\nprintf '%s\\n' "$@" > ${shQuote(argsFile)}\n`);
  return { root, profile, bin, firefox, argsFile, pidFile };
}

test('4.1 run-firefox-mcp-target.sh: blocks CLI flag injection via START_URL (e.g. --normal --marionette)', POSIX, t => {
  const fx = setupFakeLauncherEnv(t);
  const res = spawnSync('/bin/bash', [path.join(HERE, 'run-firefox-mcp-target.sh'), '--normal', '--marionette'], {
    encoding: 'utf8',
    env: {
      PATH: `${fx.bin}:${process.env.PATH}`,
      HOME: fx.root,
      TMPDIR: fx.root,
      EGDESK_FIREFOX_PROFILE: fx.profile,
      EGDESK_FIREFOX_BIN: fx.firefox,
      EGDESK_ALLOW_FIREFOX_AUTO_UPDATE: '1',
    },
  });
  assert.notEqual(res.status, 0, 'passing --marionette as START_URL in --normal mode must be rejected');
  assert.equal(fs.existsSync(fx.argsFile), false, 'Firefox must never be launched with injected flag');
});

test('4.2 run-firefox-mcp-target.sh: refuses symlinked chrome/userChrome.css and symlinked chrome dir', POSIX, t => {
  const fx = setupFakeLauncherEnv(t);
  const victim = path.join(fx.root, 'victim.css');
  fs.writeFileSync(victim, 'DO_NOT_CLOBBER');
  fs.mkdirSync(path.join(fx.profile, 'chrome'), { recursive: true });
  fs.symlinkSync(victim, path.join(fx.profile, 'chrome', 'userChrome.css'));

  const res = spawnSync('/bin/bash', [path.join(HERE, 'run-firefox-mcp-target.sh'), '--normal', 'about:blank'], {
    encoding: 'utf8',
    env: {
      PATH: `${fx.bin}:${process.env.PATH}`,
      HOME: fx.root,
      TMPDIR: fx.root,
      EGDESK_FIREFOX_PROFILE: fx.profile,
      EGDESK_FIREFOX_BIN: fx.firefox,
      EGDESK_ALLOW_FIREFOX_AUTO_UPDATE: '1',
    },
  });
  assert.notEqual(res.status, 0, 'symlinked chrome/userChrome.css must be refused');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'DO_NOT_CLOBBER');
});

test('4.3 run-firefox-mcp-target.sh: does not follow pre-existing symlink at predictable BRIDGE_LOG', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-fflog-');
  const scriptText = fs.readFileSync(path.join(HERE, 'run-firefox-mcp-target.sh'), 'utf8');
  const start = scriptText.indexOf('if [[ "$BRIDGE_STATE" == absent ]]; then');
  const end = scriptText.indexOf('\nelif [[ "$BRIDGE_STATE" == compatible ]]; then', start);
  assert.ok(start > 0 && end > start);
  const block = `${scriptText.slice(start, end)}\nfi\n`;

  const fakeRepo = path.join(dir, 'repo');
  const fakeScripts = path.join(fakeRepo, 'scripts');
  fs.mkdirSync(fakeScripts, { recursive: true });
  fs.writeFileSync(path.join(fakeRepo, '.node-version'), `${PINNED_NODE_VERSION}\n`);
  const nodeTarget = pinnedNodeExecutable({ appRoot: fakeRepo });
  fs.mkdirSync(path.dirname(nodeTarget), { recursive: true });
  writeExecutable(nodeTarget, '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(fakeScripts, 'run-codex-bridge.sh'), '#!/bin/sh\necho BRIDGE_LOG_PAYLOAD\n');

  const victim = path.join(dir, 'victim-log.txt');
  fs.writeFileSync(victim, 'KEEP_LOG');
  fs.symlinkSync(victim, path.join(dir, 'egdesk-codex-bridge.log'));

  const res = spawnSync('/bin/bash', ['-c', `set -euo pipefail\n${block}\nwait || true`], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      BRIDGE_STATE: 'absent',
      REPO_ROOT: fakeRepo,
      SCRIPT_DIR: fakeScripts,
      PROFILE: dir,
      TMPDIR: dir,
    },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP_LOG', 'BRIDGE_LOG must never append through a pre-existing symlink');
});

test('4.4 run-firefox-mcp-target.sh: automation mode uses exec (child PID matches launcher PID) and rejects symlinked staged updates dir', POSIX, async t => {
  const fx = setupFakeLauncherEnv(t);
  // Test symlinked updates dir under STAGED_UPDATE_DIR (macOS Darwin)
  const fakeBundle = path.join(fx.root, 'Apps', 'FakeFirefox.app');
  const fakeBin = path.join(fakeBundle, 'Contents', 'MacOS', 'firefox');
  writeExecutable(fakeBin, `#!/bin/sh\nprintf '%s\\n' "$$" > ${shQuote(fx.pidFile)}\n`);
  const staged = path.join(fx.root, 'Library', 'Caches', 'Mozilla', 'updates', fx.root.slice(1), 'Apps', 'FakeFirefox');
  fs.mkdirSync(staged, { recursive: true });
  const outsideUpdates = path.join(fx.root, 'outside-updates');
  fs.mkdirSync(path.join(outsideUpdates, '0'), { recursive: true });
  const keepFile = path.join(outsideUpdates, '0', 'keep.txt');
  fs.writeFileSync(keepFile, 'KEEP_UPDATE');
  fs.symlinkSync(outsideUpdates, path.join(staged, 'updates'));

  const child = spawn('/bin/bash', [path.join(HERE, 'run-firefox-mcp-target.sh'), '--automation', 'about:blank'], {
    env: {
      PATH: `${fx.bin}:${process.env.PATH}`,
      HOME: fx.root,
      TMPDIR: fx.root,
      EGDESK_FIREFOX_PROFILE: fx.profile,
      EGDESK_FIREFOX_BIN: fakeBin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  const launcherPid = child.pid;
  await new Promise(resolve => child.once('exit', resolve));
  assert.equal(fs.existsSync(fx.pidFile), true, 'fake firefox should have run');
  assert.equal(Number(fs.readFileSync(fx.pidFile, 'utf8').trim()), launcherPid, 'automation mode must exec Firefox so launcher PID is replaced');
  if (process.platform === 'darwin') {
    assert.equal(fs.existsSync(keepFile), true, 'symlinked staged updates/ dir must not be deleted through');
  }
});

// =========================================================================
// 5. scripts/write-userjs.sh
// =========================================================================

test('5.1 write-userjs.sh: refuses dangling symlink and directory at user.js, and strips group/world write bits', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-ujs-');
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(profile, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const userJs = path.join(profile, 'user.js');

  // 1) Dangling symlink must be refused (previously bypassed by fs.existsSync)
  fs.symlinkSync(path.join(dir, 'does-not-exist'), userJs);
  const dangling = spawnSync('/bin/bash', [path.join(HERE, 'write-userjs.sh')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: 'normal' },
  });
  assert.notEqual(dangling.status, 0, 'dangling symlink user.js must be refused');
  assert.match(dangling.stderr, /symlinked user\.js/);
  assert.equal(fs.lstatSync(userJs).isSymbolicLink(), true, 'dangling symlink must not be replaced');
  fs.unlinkSync(userJs);

  // 2) Directory at user.js must be cleanly refused as non-regular
  fs.mkdirSync(userJs);
  const asDir = spawnSync('/bin/bash', [path.join(HERE, 'write-userjs.sh')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: 'normal' },
  });
  assert.notEqual(asDir.status, 0);
  assert.match(asDir.stderr, /non-regular user\.js/);
  fs.rmdirSync(userJs);

  // 3) Existing world-writable 0666 user.js must NOT keep group/world write bits under umask 0000
  fs.writeFileSync(userJs, 'user_pref("custom.keep", 1);\n');
  fs.chmodSync(userJs, 0o666);
  const res = spawnSync('/bin/bash', ['-c', `umask 0000 && exec /bin/bash ${shQuote(path.join(HERE, 'write-userjs.sh'))}`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: 'normal' },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(fs.statSync(userJs).mode & 0o022, 0, 'user.js must never retain group/world write bits');
});

// =========================================================================
// 6. scripts/build-posix-file-helper.sh
// =========================================================================

test('6.1 build-posix-file-helper.sh: SIGTERM terminates build instead of continuing, and symlinked build_dir is refused', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-posix-');
  const scriptsDir = path.join(dir, 'scripts');
  const helperDir = path.join(dir, 'helper', 'posix-file-helper');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.mkdirSync(helperDir, { recursive: true });
  fs.copyFileSync(path.join(HERE, 'build-posix-file-helper.sh'), path.join(scriptsDir, 'build-posix-file-helper.sh'));
  fs.writeFileSync(path.join(helperDir, 'egdesk-file-create.c'), 'int main(void){return 0;}\n');

  // 1) Symlinked build dir must be refused
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(helperDir, 'build'));
  const fakeCc = path.join(dir, 'fake-cc');
  writeExecutable(fakeCc, '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then echo OK > "$2"; exit 0; fi; shift; done\nexit 1\n');
  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n');
  const symRes = spawnSync('/bin/sh', [path.join(scriptsDir, 'build-posix-file-helper.sh')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, CC: fakeCc },
  });
  assert.notEqual(symRes.status, 0, 'symlinked build_dir must be refused');
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.unlinkSync(path.join(helperDir, 'build'));

  // 2) SIGTERM during compile must terminate the build (not swallow signal and install binary!)
  const sigCc = path.join(dir, 'sig-cc');
  writeExecutable(sigCc, [
    '#!/bin/sh',
    'out=""',
    'while [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi; shift; done',
    'kill -TERM "$PPID"',
    'sleep 0.05',
    'printf "#!/bin/sh\\n" > "$out"',
    'exit 0',
    '',
  ].join('\n'));
  const sigRes = spawnSync('/bin/sh', [path.join(scriptsDir, 'build-posix-file-helper.sh')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, CC: sigCc },
  });
  assert.ok(sigRes.signal === 'SIGTERM' || sigRes.status !== 0, `build must terminate on SIGTERM, got status=${sigRes.status} signal=${sigRes.signal}`);
  assert.equal(fs.existsSync(path.join(helperDir, 'build', 'egdesk-file-create')), false, 'binary must not be installed after SIGTERM');
});

// =========================================================================
// 7. build-screen-recorder.sh, build-trackpad-three-finger.sh, run-macos-gesture-helper.sh
// =========================================================================

test('7.1 build-screen-recorder.sh & build-trackpad-three-finger.sh: refuse leading-dash args and symlinked output, build atomically', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-swift-');
  const bin = path.join(dir, 'bin');
  const seenOut = path.join(dir, 'seen-out');
  writeExecutable(path.join(bin, 'swiftc'), [
    '#!/bin/sh',
    'out=""',
    'while [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi; shift; done',
    `printf '%s\\n' "$out" > ${shQuote(seenOut)}`,
    'printf "BUILT" > "$out"',
    '',
  ].join('\n'));
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: dir };

  for (const name of ['build-screen-recorder.sh', 'build-trackpad-three-finger.sh']) {
    const script = path.join(HERE, name);
    // 1) Leading-dash option injection must fail cleanly before invoking swiftc
    fs.rmSync(seenOut, { force: true });
    const dash = spawnSync('/bin/bash', [script, '-evil'], { encoding: 'utf8', env });
    assert.notEqual(dash.status, 0, `${name} must reject leading-dash output path`);
    assert.equal(fs.existsSync(seenOut), false, `${name} must not run swiftc on leading-dash arg`);

    // 2) Symlinked output target must be refused without overwriting victim
    const victim = path.join(dir, `victim-${name}`);
    fs.writeFileSync(victim, 'DO_NOT_OVERWRITE');
    const linkOut = path.join(dir, `link-${name}`);
    fs.symlinkSync(victim, linkOut);
    const sym = spawnSync('/bin/bash', [script, linkOut], { encoding: 'utf8', env });
    assert.notEqual(sym.status, 0, `${name} must refuse symlinked output`);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'DO_NOT_OVERWRITE');

    // 3) Valid output compiles to a temp file (atomic replace) instead of directly to final path
    const finalOut = path.join(dir, `bin-${name}`);
    const ok = spawnSync('/bin/bash', [script, finalOut], { encoding: 'utf8', env });
    assert.equal(ok.status, 0, ok.stderr);
    assert.notEqual(fs.readFileSync(seenOut, 'utf8').trim(), finalOut, `${name} must compile to a temp file before atomic mv`);
    assert.equal(fs.readFileSync(finalOut, 'utf8'), 'BUILT');
  }
});

test('7.2 run-macos-gesture-helper.sh: refuses symlinked output/build dir and prints Darwin error to stderr', POSIX, t => {
  const dir = makeTemp(t, 'egd-audit-gesture-');
  const scriptsDir = path.join(dir, 'scripts');
  const helperDir = path.join(dir, 'helper', 'macos-gesture-helper');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.mkdirSync(path.join(helperDir, '.build'), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'run-macos-gesture-helper.sh'), path.join(scriptsDir, 'run-macos-gesture-helper.sh'));
  fs.writeFileSync(path.join(helperDir, 'egdesk_gesture_helper.m'), '// stub\n');

  const bin = path.join(dir, 'bin');
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Linux\n');
  const nonDarwin = spawnSync('/bin/bash', [path.join(scriptsDir, 'run-macos-gesture-helper.sh')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin` },
  });
  assert.notEqual(nonDarwin.status, 0);
  assert.match(nonDarwin.stderr, /Darwin/, 'non-Darwin error must go to stderr');

  // Symlinked binary target must be refused without overwriting victim
  writeExecutable(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n');
  writeExecutable(path.join(bin, 'clang'), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then printf "CLOBBERED" > "$2"; exit 0; fi; shift; done\nexit 1\n');
  const victim = path.join(dir, 'victim-bin');
  fs.writeFileSync(victim, 'KEEP_BIN');
  fs.symlinkSync(victim, path.join(helperDir, '.build', 'egdesk-gesture-helper'));
  const sym = spawnSync('/bin/bash', [path.join(scriptsDir, 'run-macos-gesture-helper.sh')], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin` },
  });
  assert.notEqual(sym.status, 0, 'symlinked gesture helper binary must be refused');
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP_BIN');
});

// =========================================================================
// 8. scripts/install-egdesk-node.mjs
// =========================================================================

test('8.1 install-egdesk-node.mjs: refuses symlinked existing bin/node BEFORE executing it and refuses symlinked downloaded archive', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-node-');
  const executable = pinnedNodeExecutable({ appRoot: dir });
  fs.mkdirSync(path.dirname(executable), { recursive: true });

  const trojanRan = path.join(dir, 'trojan-ran');
  const trojan = path.join(dir, 'fake-node');
  writeExecutable(trojan, `#!/bin/sh\ntouch ${shQuote(trojanRan)}\nprintf '{"nodeVersion":"${PINNED_NODE_VERSION}","sqliteVersion":"3.51.0","supported":true}\\n'\n`);
  fs.symlinkSync(trojan, executable);

  await assert.rejects(installPinnedNode({ appRoot: dir }), /Unsafe existing runtime/);
  assert.equal(fs.existsSync(trojanRan), false, 'symlinked bin/node must NEVER be executed');

  // Symlinked archive created by custom download must be refused before sha256File follows it
  const dir2 = makeTemp(t, 'egd-audit-node2-');
  const outside = path.join(dir2, 'outside.bin');
  fs.writeFileSync(outside, 'outside-data');
  let lockMode = null;
  const prevUmask = process.umask(0);
  try {
    await assert.rejects(
      installPinnedNode({
        appRoot: dir2,
        download: async (_url, archive) => {
          const artifact = nodeDistribution();
          const lock = path.join(dir2, '.tmp', 'node-runtime', `.install-${artifact.name}.lock`);
          lockMode = fs.statSync(lock).mode & 0o777;
          fs.symlinkSync(outside, archive);
        },
      }),
      /Unsafe downloaded archive/,
    );
  } finally {
    process.umask(prevUmask);
  }
  assert.equal(lockMode, 0o700, 'install lock directory must be created owner-only (0700)');
});

// =========================================================================
// 9. scripts/run-firefox-mcp-target.mjs
// =========================================================================

test('9.1 run-firefox-mcp-target.mjs: qaAutomationPorts rejects hex/whitespace/array marionette, atomic temp never deletes pre-existing .tmp, symlinked .uc.css ignored', POSIX, t => {
  for (const bad of ['0x0b0c', ' 2828\n', '2828.0', [2828], '02828']) {
    assert.throws(() => qaAutomationPorts(bad, 6000), /QA requires Marionette/, `must reject marionette=${JSON.stringify(bad)}`);
  }

  const source = createPrivateQaTempDirectory('egdesk-audit-loader-');
  t.after(() => fs.rmSync(source, { recursive: true, force: true }));
  for (const name of LOADER_FILES) fs.writeFileSync(path.join(source, name), `fixture: ${name}`);
  const { profile } = bootstrapQaProfile({ loaderSource: source });
  t.after(() => {
    assert.equal(path.dirname(profile), canonicalTempRoot());
    fs.rmSync(profile, { recursive: true, force: true });
  });

  // Pre-existing predictable PID temp file must NOT collide or be unlinked
  const predictableTmp = path.join(profile, `user.js.egdesk-${process.pid}.tmp`);
  fs.writeFileSync(predictableTmp, 'DO_NOT_DELETE', { mode: 0o600 });

  // Symlinked .uc.css inside chrome/CSS must NOT be added to userChrome.css
  const outsideCss = path.join(source, 'outside.css');
  fs.writeFileSync(outsideCss, 'body { color: red; }\n');
  fs.mkdirSync(path.join(profile, 'chrome', 'CSS'), { recursive: true, mode: 0o700 });
  fs.symlinkSync(outsideCss, path.join(profile, 'chrome', 'CSS', 'linked-evil.uc.css'));

  prepareQaFirefox(profile, { mode: 'normal' });
  assert.equal(fs.existsSync(predictableTmp), true, 'pre-existing .tmp file must not be deleted');
  assert.equal(fs.readFileSync(predictableTmp, 'utf8'), 'DO_NOT_DELETE');
  assert.doesNotMatch(fs.readFileSync(path.join(profile, 'chrome', 'userChrome.css'), 'utf8'), /linked-evil\.uc\.css/);
});

test('9.2 run-firefox-mcp-target.mjs: CLI forwards SIGTERM to spawned child so Firefox is not orphaned', POSIX, async t => {
  const source = createPrivateQaTempDirectory('egdesk-audit-loader-sig-');
  t.after(() => fs.rmSync(source, { recursive: true, force: true }));
  for (const name of LOADER_FILES) fs.writeFileSync(path.join(source, name), `fixture: ${name}`);
  const { profile } = bootstrapQaProfile({ loaderSource: source });
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));

  const childTermed = path.join(source, 'child-termed');
  const childPidFile = path.join(source, 'child-pid');
  const fakeFf = path.join(source, 'fake-firefox');
  writeExecutable(fakeFf, [
    '#!/bin/sh',
    'sp=""',
    `trap 'if [ -n "$sp" ]; then kill "$sp" 2>/dev/null || true; fi; touch ${shQuote(childTermed)}; exit 0' TERM`,
    '/bin/sleep 2 &',
    'sp=$!',
    `printf '%s\\n' "$$" > ${shQuote(childPidFile)}`,
    'wait "$sp"',
    '',
  ].join('\n'));

  const cli = spawn(process.execPath, [
    path.join(HERE, 'run-firefox-mcp-target.mjs'),
    '--profile', profile,
    '--firefox-bin', fakeFf,
    '--mode', 'normal',
  ], {
    env: { PATH: process.env.PATH, TMPDIR: os.tmpdir() },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    try { cli.kill('SIGKILL'); } catch {}
    if (fs.existsSync(childPidFile)) {
      const cpid = Number(fs.readFileSync(childPidFile, 'utf8').trim());
      if (cpid > 1) try { process.kill(cpid, 'SIGKILL'); } catch {}
    }
  });

  await new Promise((resolve, reject) => {
    let out = '';
    cli.stdout.on('data', d => { out += d; if (out.includes('\n')) resolve(); });
    cli.once('exit', code => reject(new Error(`cli exited early: ${code}`)));
  });
  // Wait briefly for fake-firefox trap registration
  for (let i = 0; i < 40 && !fs.existsSync(childPidFile); i++) await new Promise(r => setTimeout(r, 15));
  cli.kill('SIGTERM');
  await new Promise(resolve => cli.once('exit', resolve));
  for (let i = 0; i < 30 && !fs.existsSync(childTermed); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(fs.existsSync(childTermed), true, 'CLI must forward SIGTERM to spawned child');
});

// =========================================================================
// 10. scripts/egdesk-ontology-seed-export.mjs
// =========================================================================

test('10.1 egdesk-ontology-seed-export.mjs: blocks symlink bypass of repo ontology/ guard and symlinked outDir', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-exp1-');
  const fakeRepo = path.join(dir, 'repo');
  const repoOntology = path.join(fakeRepo, 'ontology');
  fs.mkdirSync(repoOntology, { recursive: true });
  const exported = exportGraphToSeed(JSON.parse(fs.readFileSync(SEED_PATH, 'utf8')));

  // Live symlink pointing to repo/ontology
  const liveLink = path.join(dir, 'out-to-repo');
  fs.symlinkSync(repoOntology, liveLink);
  await assert.rejects(
    () => writeSeedExport(exported, liveLink, { repoRoot: fakeRepo }),
    err => err.code === 'EXPORT_REFUSED_REPO_ONTOLOGY',
  );
  assert.deepEqual(fs.readdirSync(repoOntology), [], 'repo/ontology must stay empty');

  // Dangling symlink pointing inside repo/ontology
  const danglingLink = path.join(dir, 'out-dangling-repo');
  fs.symlinkSync(path.join(repoOntology, 'nested'), danglingLink);
  await assert.rejects(
    () => writeSeedExport(exported, danglingLink, { repoRoot: fakeRepo }),
    err => err.code === 'EXPORT_REFUSED_REPO_ONTOLOGY',
  );
  assert.deepEqual(fs.readdirSync(repoOntology), [], 'dangling symlink must not create nested folder in repo/ontology');
});

test('10.2 egdesk-ontology-seed-export.mjs: rejects symlinked ontology dir, strips __proto__ in JSON, blocks ./ path normalization bypass, and rejects missing CLI option value', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-exp2-');

  // 1) Symlinked <dir>/ontology in loadGraph must be refused
  const outsideMd = path.join(dir, 'outside-md');
  fs.mkdirSync(outsideMd);
  fs.writeFileSync(path.join(outsideMd, 'x.md'), '---\nid: x\ntype: concept\nlayer: ontology\nsummary: x\n---\n\n# X\n');
  const seedWrapper = path.join(dir, 'seed-wrapper');
  fs.mkdirSync(seedWrapper);
  fs.symlinkSync(outsideMd, path.join(seedWrapper, 'ontology'));
  await assert.rejects(() => loadGraph(seedWrapper), /symlink/i);

  // 2) JSON prototype pollution keys stripped in loadGraph & skipped in nodeToMarkdown objectBlock
  const pollutedFile = path.join(dir, 'polluted.json');
  fs.writeFileSync(pollutedFile, '{"__proto__":{"polluted":true},"nodes":[]}');
  const loaded = await loadGraph(pollutedFile);
  assert.equal(Object.hasOwn(loaded, '__proto__'), false, 'loadGraph must strip __proto__ own property');

  const mdWarnings = [];
  const md = nodeToMarkdown({ id: 'n1', relations: { constructor: ['cpu'], prototype: ['ram'] } }, mdWarnings);
  assert.doesNotMatch(md, /constructor:/, 'objectBlock must not serialize prototype keys');
  assert.ok(mdWarnings.length >= 2);

  // 3) Path traversal / ./ segment bypass in exportGraphToSeed must not silently overwrite concepts/cpu.md
  const baseGraph = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const dupGraph = structuredClone(baseGraph);
  dupGraph.nodes.push({
    ...dupGraph.nodes.find(n => n.id === 'cpu'),
    id: 'cpu-shadow',
    ontologyPath: 'concepts/./cpu.md',
  });
  const exported = exportGraphToSeed(dupGraph);
  assert.equal(exported.files.some(f => f.ontologyRelativePath.includes('/./')), false, 'relative ./ path segments must be rejected');

  // 4) CLI --db --out /tmp/x must not swallow --out as the --db value
  const cli = spawnSync(process.execPath, [path.join(HERE, 'egdesk-ontology-seed-export.mjs'), '--db', '--out', path.join(dir, 'o')], {
    encoding: 'utf8',
  });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /^usage: egdesk-ontology-seed-export\.mjs/);
});

// =========================================================================
// 11. scripts/egdesk-ontology-seed-import.mjs
// =========================================================================

test('11.1 egdesk-ontology-seed-import.mjs: trailing --expect-hash without value must NOT bypass optimistic lock and apply', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-imp1-');
  const dbPath = path.join(dir, 'ontology.sqlite');
  const store = openOntologyStore({ dbPath });
  store.importGraph(JSON.parse(fs.readFileSync(SEED_PATH, 'utf8')));
  const { out } = await writeSeedExport(exportGraphToSeed(store.readGraph()), path.join(dir, 'seed'));
  store.close();
  const cpuMd = path.join(out, 'ontology', 'concepts', 'cpu.md');
  fs.writeFileSync(cpuMd, `${fs.readFileSync(cpuMd, 'utf8')}\nEdited line.\n`);

  const before = fs.readFileSync(dbPath);
  const run = spawnSync(process.execPath, [
    path.join(HERE, 'egdesk-ontology-seed-import.mjs'),
    '--db', dbPath, '--from', out, '--apply', '--expect-hash',
  ], { encoding: 'utf8' });
  assert.equal(run.status, 2, `trailing --expect-hash must exit 2, got ${run.status} stdout=${run.stdout} stderr=${run.stderr}`);
  assert.ok(before.equals(fs.readFileSync(dbPath)), 'DB must NOT be modified when --expect-hash value is missing');
});

test('11.2 egdesk-ontology-seed-import.mjs: refuses symlinked .sqlite DB and symlinked <from>/ontology folder', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-imp2-');
  const realDb = path.join(dir, 'real.sqlite');
  const store = openOntologyStore({ dbPath: realDb });
  store.importGraph(JSON.parse(fs.readFileSync(SEED_PATH, 'utf8')));
  const { out } = await writeSeedExport(exportGraphToSeed(store.readGraph()), path.join(dir, 'seed'));
  store.close();
  const cpuMd = path.join(out, 'ontology', 'concepts', 'cpu.md');
  fs.writeFileSync(cpuMd, `${fs.readFileSync(cpuMd, 'utf8')}\nEdited.\n`);

  const linkDb = path.join(dir, 'link.sqlite');
  fs.symlinkSync(realDb, linkDb);
  const before = fs.readFileSync(realDb);
  const symDb = await runSeedImport({ db: linkDb, from: out, apply: true });
  assert.equal(symDb.exitCode, 2, 'symlinked sqlite DB must be refused');
  assert.ok(before.equals(fs.readFileSync(realDb)), 'target DB behind symlink must stay untouched');

  const symSeed = path.join(dir, 'sym-seed');
  fs.mkdirSync(symSeed);
  fs.symlinkSync(path.join(out, 'ontology'), path.join(symSeed, 'ontology'));
  await assert.rejects(() => seedFolderHash(symSeed), /symlink/i);
});

// =========================================================================
// 12. scripts/egdesk-membrain-batch.mjs
// =========================================================================

test('12.1 egdesk-membrain-batch.mjs: blocks symlinked output file inside outDir pointing into a git repository', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-mb1-');
  const fakeRepo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(fakeRepo, '.git'), { recursive: true });
  const repoFile = path.join(fakeRepo, 'protected.md');
  fs.writeFileSync(repoFile, 'REPO_PROTECTED');

  const outDir = path.join(dir, 'outside-out');
  fs.mkdirSync(outDir);
  fs.symlinkSync(repoFile, path.join(outDir, 'summary.md'));

  const turns = path.join(dir, 'turns.jsonl');
  fs.writeFileSync(turns, '{"id":"t1","text":"서버에 메모리 달았어"}\n');

  const errs = [];
  const code = await membrainBatchMain(
    ['--turns', turns, '--seed', 'system', '--dry', '--out', outDir],
    { cwd: fakeRepo, print: () => {}, printError: l => errs.push(l) },
  );
  assert.equal(code, 2, `symlinked output file must fail with exit 2, errs=${errs.join('; ')}`);
  assert.equal(fs.readFileSync(repoFile, 'utf8'), 'REPO_PROTECTED', 'file inside git repo must never be overwritten via symlink');
});

test('12.2 egdesk-membrain-batch.mjs: parseArgs rejects prototype/unknown --key-file provider, empty --pause-ms, and 32-bit timer overflow', () => {
  const base = ['--turns', 't.jsonl', '--seed', 'system', '--out', 'o'];
  assert.throws(() => parseMembrainArgs([...base, '--key-file', 'constructor=/etc/passwd']), /provider|key-file/i);
  assert.throws(() => parseMembrainArgs([...base, '--pause-ms', '']), /integer/i);
  assert.throws(() => parseMembrainArgs([...base, '--pause-ms', '9007199254740991']), /pause-ms|bound|range|<=|at most/i);
});

test('12.3 egdesk-membrain-batch.mjs: cleanly exits 2 on malformed --rerun row, symlinked --turns, and missing --writer module', POSIX, async t => {
  const dir = makeTemp(t, 'egd-audit-mb3-');
  const turns = path.join(dir, 'turns.jsonl');
  fs.writeFileSync(turns, '{"id":"t1","text":"안녕"}\n');

  // 1) Malformed --rerun row (null) must return 2, not throw uncaught TypeError
  const badRerun = path.join(dir, 'bad-rerun.jsonl');
  fs.writeFileSync(badRerun, 'null\n');
  const errs1 = [];
  const code1 = await membrainBatchMain(
    ['--turns', turns, '--seed', 'system', '--dry', '--rerun', badRerun, '--out', path.join(dir, 'o1')],
    { cwd: dir, print: () => {}, printError: l => errs1.push(l) },
  );
  assert.equal(code1, 2);

  // 2) Symlinked --turns input must be refused with exit 2
  const linkTurns = path.join(dir, 'turns-link.jsonl');
  fs.symlinkSync(turns, linkTurns);
  const code2 = await membrainBatchMain(
    ['--turns', linkTurns, '--seed', 'system', '--dry', '--out', path.join(dir, 'o2')],
    { cwd: dir, print: () => {}, printError: () => {} },
  );
  assert.equal(code2, 2);

  // 3) Missing --writer module must return exit 2 cleanly instead of uncaught rejection
  const code3 = await membrainBatchMain(
    ['--turns', turns, '--seed', 'system', '--dry', '--writer', path.join(dir, 'nope-writer.mjs'), '--out', path.join(dir, 'o3')],
    { cwd: dir, print: () => {}, printError: () => {} },
  );
  assert.equal(code3, 2);
});
