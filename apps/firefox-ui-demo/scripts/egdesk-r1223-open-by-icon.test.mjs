// EG-Desk opened from its icon: the window starts the bridge itself, and the launcher replaces only an idle older bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BRIDGE_START_COMMAND, createBridgeStarter, readBridgeStartRecord } from '../overlay/resources/EGDeskBridgePort.sys.mjs';
import { bridgeFolderId, bridgeStartRecord, computeBridgeBuildHash, writeBridgeStartRecord } from '../helper/egdesk-bridge-build.mjs';
import { ontologyProfileId, stopIdleOutdatedBridge } from '../helper/egdesk-ontology-http.mjs';
import { inspectSqliteRuntime } from '../helper/egdesk-sqlite-runtime.mjs';
import { PINNED_NODE_VERSION, pinnedNodeExecutable } from '../helper/egdesk-node-runtime.mjs';
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs';

const POSIX = { skip: process.platform === 'win32' };
const APP = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(50); } return false; };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const temp = (t, name) => { const dir = createPrivateQaTempDirectory(name); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('the window starts a missing bridge once, waits for it, and gives up after a few that never hold', async () => {
  let clock = 0, port = false, record = {}, started = 0, works = true;
  const make = () => createBridgeStarter({ record: async () => record, listening: async () => port, start: async () => { started++; return works; }, now: () => clock });
  let starter = make();
  assert.deepEqual(await Promise.all([starter.attempt(), starter.attempt()]), [true, true], 'two windows, one start');
  assert.equal(started, 1);
  clock = 9000; assert.equal(await starter.attempt(), true); assert.equal(started, 1, 'still on its way');
  for (let i = 0; i < 20; i++) { clock += 10000; await starter.attempt(); }
  assert.equal(started, 5); assert.equal(await starter.attempt(), false, 'the screen may now say that the connection is lost');
  starter.retry(); assert.equal(await starter.attempt(), true, 'the person pressed the retry'); assert.equal(started, 6);
  // A bridge that keeps dying right after the connection does not clear the count; one that held does.
  starter = make(); started = 0; clock = 0;
  for (let i = 0; i < 9; i++) { await starter.attempt(); clock += 11000; starter.connected(); clock += 1000; starter.lost(); }
  assert.equal(started, 5);
  starter.connected(); clock += 60000; starter.lost(); assert.equal(await starter.attempt(), true);
  // Someone answers there, or it is not known: never started. No record: never started.
  for (const answer of [true, null]) { starter = make(); started = 0; port = answer; assert.equal(await starter.attempt(), false); assert.equal(started, 0); }
  port = false; record = null; starter = make(); assert.equal(await starter.attempt(), false); assert.equal(started, 0);
  record = {}; works = false; starter = make(); assert.equal(await starter.attempt(), false); clock += 60000; await starter.attempt(); assert.equal(started, 1, 'a start refused by the script is not repeated');
});

test('the record names this bridge for this profile and port only, and carries no secret', t => {
  const profile = temp(t, 'egdesk-start-record-');
  fs.mkdirSync(path.join(profile, 'chrome', 'resources'), { recursive: true });
  const env = { PATH: '/opt/x/bin:/usr/bin', HOME: '/nobody', EGDESK_DESK_TOOLS: 'on', EGDESK_FIREFOX_BIN: '/x', EGDESK_QA_FIXTURE_PORT: '1', EGDESK_SOME_API_KEY: 'hidden-value', EGDESK_TEAM_TOKEN: 'hidden-value', EGDESK_CARD_MCP_NONCE: 'hidden-value', EGDESK_HOST_NONCE: 'hidden-value', EGDESK_OPEN_URL_SESSION: 'hidden-value', GEMINI_API_KEY: 'hidden-value',
    EGDESK_GEMINI_DECISION_KEY_FILE: '/x/key.txt', EGDESK_STATE_TOKEN_UNIFICATION: 'on' };
  writeBridgeStartRecord(profile, { port: 45001, node: '/n/node', env });
  const file = path.join(profile, 'chrome', 'resources', 'egdesk-bridge-start.json'), text = fs.readFileSync(file, 'utf8'), saved = JSON.parse(text);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(text, /hidden-value/);
  assert.deepEqual(saved.env, { EGDESK_DESK_TOOLS: 'on', EGDESK_GEMINI_DECISION_KEY_FILE: '/x/key.txt', EGDESK_STATE_TOKEN_UNIFICATION: 'on', PATH: '/opt/x/bin:/usr/bin' });
  assert.equal(readBridgeStartRecord(saved, { profile, port: 45001 }).env.EGDESK_FIREFOX_PROFILE, profile);
  const { env: read } = readBridgeStartRecord({ ...saved, env: { ...saved.env, ...env, BASH_ENV: '/x', NODE_OPTIONS: '--require /x', DYLD_INSERT_LIBRARIES: '/x', EGDESK_FIREFOX_PROFILE: '/other', LANG: 7 } }, { profile, port: 45001 });
  assert.deepEqual(read, { ...saved.env, EGDESK_FIREFOX_PROFILE: profile }, 'the window takes only what the launcher may write');
  assert.equal(readBridgeStartRecord(saved, { profile: profile + '-copy', port: 45001 }), null, 'a copied profile');
  assert.equal(readBridgeStartRecord(saved, { profile, port: 39218 }), null);
  for (const bad of [{ version: 2 }, { root: 'x' }, { root: '/a/../b' }, { node: '' }, { buildHash: 'x' }]) assert.equal(readBridgeStartRecord({ ...saved, ...bad }, { profile, port: 45001 }), null);
  const launcher = fs.readFileSync(path.join(APP, 'scripts/run-firefox-mcp-target.sh'), 'utf8');
  assert.ok(launcher.indexOf('--start-record "$PROFILE"') > launcher.indexOf('cp -R "$REPO_ROOT"/overlay/resources/.') && launcher.indexOf('--start-record') < launcher.indexOf('nohup "$SCRIPT_DIR/run-codex-bridge.sh"'));
});

// A folder with the real scripts and a small stand-in for the bridge that listens on EGDESK_BRIDGE_PORT.
const BRIDGE = `import http from 'node:http'; import fs from 'node:fs'; fs.appendFileSync(process.env.EGDESK_DATA_DIR + '/starts', process.pid + ' ' + process.ppid + '\\n');
if (process.env.FAKE_CHILD) (await import('node:child_process')).spawn('/bin/sleep', ['60'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] }).unref();
if (fs.existsSync(process.env.EGDESK_DATA_DIR + '/die')) process.exit(1);
const health = () => JSON.parse(fs.readFileSync(process.env.EGDESK_DATA_DIR + '/health.json', 'utf8'));
const s = http.createServer((q, r) => { const h = health(); r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ ...h, process: h.process && { pid: process.pid, ...h.process } })) }).on('error', () => process.exit(0));
setTimeout(() => s.listen(Number(process.env.EGDESK_BRIDGE_PORT), '127.0.0.1'), 700);
process.on('SIGTERM', () => { fs.writeFileSync(process.env.EGDESK_DATA_DIR + '/ended', 'yes'); setTimeout(() => process.exit(0), 500) })`;
async function folder(t) {
  const base = createPrivateQaTempDirectory('egdesk-open-icon-'), root = path.join(base, 'app'), data = path.join(base, 'data'), profile = path.join(base, 'profile');
  for (const dir of [path.join(root, 'scripts'), path.join(root, 'helper'), data, path.join(profile, 'chrome', 'resources')]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(APP, 'scripts/run-codex-bridge.sh'), path.join(root, 'scripts/run-codex-bridge.sh'));
  for (const name of ['egdesk-sqlite-runtime.mjs', 'egdesk-bridge-build.mjs', 'egdesk-node-runtime.mjs', 'egdesk-bridge-ports.mjs']) fs.copyFileSync(path.join(APP, 'helper', name), path.join(root, 'helper', name));
  fs.writeFileSync(path.join(root, '.node-version'), PINNED_NODE_VERSION + '\n');
  fs.writeFileSync(path.join(root, 'helper/codex-bridge-server.mjs'), BRIDGE);
  const node = pinnedNodeExecutable({ appRoot: root }); fs.mkdirSync(path.dirname(node), { recursive: true }); fs.symlinkSync(process.execPath, node);
  const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: base, TMPDIR: base, EGDESK_DATA_DIR: data, EGDESK_BRIDGE_PORT: String(port), EGDESK_FIREFOX_PROFILE: profile };
  const rows = () => { try { return fs.readFileSync(path.join(data, 'starts'), 'utf8').trim().split('\n').map(line => line.split(' ').map(Number)); } catch { return []; } };
  const starts = () => rows().map(row => row[0]), owner = () => rows().at(-1)?.[1] ?? null, owners = () => rows().map(row => row[1]);
  const up = () => fetch(`http://127.0.0.1:${port}/health`).then(response => response.json(), () => null);
  const hash = () => spawnSync(node, [path.join(root, 'helper/egdesk-bridge-build.mjs')], { encoding: 'utf8' }).stdout.trim();
  const press = (buildHash = hash()) => spawnSync('/bin/bash', ['-c', BRIDGE_START_COMMAND, 'egdesk-bridge-start', node, root, buildHash], { env, encoding: 'utf8', timeout: 20000 }).status;
  fs.writeFileSync(path.join(data, 'health.json'), '{}');
  // Only what this folder started, and before the folder is gone (hooks run in the order they were added).
  t.after(async () => {
    const mine = pid => pid && alive(pid) && spawnSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.includes(path.basename(base));
    for (const pid of [...owners(), ...starts()]) if (mine(pid)) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    await until(() => ![...owners(), ...starts()].some(mine), 4000);
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, root, data, profile, node, port, env, starts, owner, owners, up, hash, press };
}

test('started from the window it outlives it, and a second start beside it does nothing', POSIX, async t => {
  const fx = await folder(t);
  assert.equal(fx.press(), 0); assert.equal(fx.press(), 0, 'while the first one is still starting');
  assert.ok(await until(fx.up)); await sleep(500);
  assert.equal(fx.starts().length, 1, 'one bridge');
  const supervisor = fx.owner(); assert.ok(alive(supervisor));
  assert.notEqual(spawnSync('/bin/ps', ['-o', 'pgid=', '-p', String(supervisor)], { encoding: 'utf8' }).stdout.trim(), spawnSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim(), 'its own process group');
  process.kill(fx.starts()[0], 'SIGTERM');
  assert.ok(await until(() => !alive(supervisor)));
  assert.equal(fx.press(), 0); assert.ok(await until(() => fx.starts().length === 2)); assert.ok(await until(fx.up));
});

// Runs the supervisor itself, without the port check of its callers: only the lock decides. Settled when it has started its bridge or ended.
const supervise = async (fx, { script = path.join(fx.root, 'scripts/run-codex-bridge.sh'), env = {} } = {}) => {
  const child = spawn('/bin/bash', [script], { env: { ...fx.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let said = '', closed = false; child.stderr.on('data', chunk => { said += chunk; }); child.once('close', () => { closed = true; });
  const started = () => fx.owners().includes(child.pid);
  assert.ok(await until(() => started() || closed, 30000), said);
  if (closed) return { ran: false, code: child.exitCode, said };
  child.stderr.destroy(); child.unref();
  return { ran: true, pid: child.pid, said };
};

test('one bridge per data folder: at once, through a link, and from another folder', POSIX, async t => {
  const fx = await folder(t);
  for (let round = 0; round < 10; round++) {
    const before = fx.starts().length, runs = await Promise.all([1, 2, 3, 4].map(() => supervise(fx)));
    assert.equal(runs.filter(run => run.ran).length, 1, `round ${round}: one supervisor`);
    assert.equal(fx.starts().length, before + 1, `round ${round}: one bridge`);
    for (const run of runs) if (!run.ran) { assert.equal(run.code, 0); assert.match(run.said, /supervisor: already running/); }
    const keeper = runs.find(run => run.ran).pid;
    if (round < 9) { process.kill(keeper, 'SIGTERM'); assert.ok(await until(() => !alive(keeper))); continue; }
    // The same folder through a link, another folder with the same data on another port, and the data folder through a link.
    const link = path.join(fx.base, 'link'), other = path.join(fx.base, 'other'), dataLink = path.join(fx.base, 'data-link');
    fs.symlinkSync(fx.root, link); fs.symlinkSync(fx.data, dataLink); fs.cpSync(fx.root, other, { recursive: true, verbatimSymlinks: true });
    for (const [script, env] of [[link, {}], [other, { EGDESK_BRIDGE_PORT: String(fx.port + 1) }], [other, { EGDESK_DATA_DIR: dataLink }]]) {
      assert.equal((await supervise(fx, { script: path.join(script, 'scripts/run-codex-bridge.sh'), env })).ran, false);
    }
    assert.equal(fx.starts().length, before + 1);
  }
});

// The window code itself, with the few parts of Firefox it uses standing on Node: what it starts is really started.
const windowOf = async (t, fx, name) => {
  const env = { HOME: fx.base, TMPDIR: fx.base }, asked = [];
  const parts = {
    Services: { startup: { shuttingDown: false }, appinfo: { OS: 'Darwin' }, env: { exists: key => key in env, get: key => env[key] ?? '' } },
    PathUtils: { profileDir: fx.profile, join: path.join },
    IOUtils: { exists: async file => fs.existsSync(file), stat: async file => { const info = fs.statSync(file); return { type: 'regular', permissions: info.mode & 0o777 }; }, readJSON: async file => JSON.parse(fs.readFileSync(file, 'utf8')) },
    ChromeUtils: { importESModule: () => ({ Subprocess: { call: async ({ command, arguments: args, environment }) => {
      const child = spawn(command, args, { env: environment, stdio: 'ignore' }), row = { title: args[2], code: null };
      asked.push(row);
      const ended = new Promise(resolve => child.once('exit', code => { row.code = code; resolve({ exitCode: code }); }));
      return { wait: () => ended };
    } } }) },
  };
  const before = Object.fromEntries(Object.keys(parts).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, parts); t.after(() => Object.assign(globalThis, before));
  const { bridgeStarter } = await import(`../overlay/resources/EGDeskBridgePort.sys.mjs?${name}`);
  bridgeStarter({ port: fx.port });
  return asked;
};

test('a window opened from its icon asks the bridge T3 started for the port, once and only when it can start its own', POSIX, async t => {
  const fx = await folder(t), shared = path.join(fx.base, '.local/share/egdesk-dev-wiki/bridge');
  fs.copyFileSync(path.join(APP, 'helper/egdesk-managed-bridge.mjs'), path.join(fx.root, 'helper/egdesk-managed-bridge.mjs'));
  fs.mkdirSync(shared, { recursive: true, mode: 0o700 });
  const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }), claimed = path.join(shared, 'app.json');
  const record = path.join(fx.profile, 'chrome/resources/egdesk-bridge-start.json');
  const ready = extra => put(record, { version: 1, profile: fx.profile, port: fx.port, root: fx.root, node: fx.node, buildHash: fx.hash(), env: {}, ...extra });
  // Stands in for the bridge T3 started: it ends when the app has asked.
  const other = () => {
    const child = spawn(fx.node, ['-e', `const fs = require('node:fs'); setInterval(() => { if (fs.existsSync(${JSON.stringify(claimed)})) process.exit(0) }, 50)`], { stdio: 'ignore' });
    t.after(() => { child.kill('SIGTERM'); }); put(path.join(shared, 'worker.json'), { pid: child.pid, commit: '1'.repeat(40) });
    return child;
  };
  put(path.join(shared, 'config.json'), { port: fx.port, enabled: true });

  ready(); assert.deepEqual(await windowOf(t, fx, 'none'), [], 'no bridge of T3: nothing is run');
  const held = other();
  for (const [name, extra] of [['newer-code', { buildHash: '0'.repeat(64) }], ['other-profile', { profile: fx.profile + '-copy' }]]) {
    ready(extra); const asked = await windowOf(t, fx, name);
    await until(() => asked.length > 0 && asked[0].code !== null, name === 'newer-code' ? 15000 : 1500); // 물어야 하는 때는 답이 올 때까지, 묻지 않아야 하는 때는 잠깐만 기다린다
    assert.deepEqual(asked.map(row => row.code), name === 'newer-code' ? [3] : [], name);
    assert.ok(!fs.existsSync(claimed) && held.exitCode === null, `${name}: it stays on the bridge that is there`);
  }
  ready(); const asked = await windowOf(t, fx, 'mine');
  // Both have ended; which of the two ends Node hears of first is up to the machine.
  assert.ok(await until(() => asked[0]?.code === 0 && held.exitCode === 0));
  assert.deepEqual(asked, [{ title: 'egdesk-bridge-claim', code: 0 }]);
  assert.ok(Date.now() - JSON.parse(fs.readFileSync(claimed, 'utf8')).at < 20000);

  // The bridge of T3 is on another port than this window: it is left alone.
  fs.rmSync(claimed); const elsewhere = other(); put(path.join(shared, 'config.json'), { port: fx.port + 1, enabled: true });
  const far = await windowOf(t, fx, 'other-port'); assert.ok(await until(() => far[0]?.code === 0));
  assert.ok(!fs.existsSync(claimed) && elsewhere.exitCode === null);
});

test('the bridge of the window waits for the one that is just giving the data up', POSIX, async t => {
  const fx = await folder(t), first = await supervise(fx); assert.ok(first.ran); assert.ok(await until(fx.up));
  const command = fs.readFileSync(path.join(APP, 'overlay/resources/EGDeskBridgePort.sys.mjs'), 'utf8');
  assert.match(command, /run\(BRIDGE_START_COMMAND, 'egdesk-bridge-start', found, \{ EGDESK_BRIDGE_APP_PRIORITY: 'on' \}\)/);
  process.kill(first.pid, 'SIGTERM');
  assert.equal(spawnSync('/bin/bash', ['-c', BRIDGE_START_COMMAND, 'egdesk-bridge-start', fx.node, fx.root, fx.hash()], { env: { ...fx.env, EGDESK_BRIDGE_APP_PRIORITY: 'on' }, timeout: 20000 }).status, 0);
  assert.ok(await until(() => fx.starts().length === 2)); assert.ok(await until(fx.up));
});

test('the lock ends with its supervisor: after a kill, and while a child of the bridge lives on', POSIX, async t => {
  const fx = await folder(t), first = await supervise(fx, { env: { FAKE_CHILD: '1' } });
  assert.ok(first.ran); assert.ok(await until(fx.up));
  const bridge = fx.starts()[0], left = () => spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout.split('\n').map(line => line.trim().split(/\s+/)).filter(row => Number(row[1]) === bridge && row[2] === '/bin/sleep').map(row => Number(row[0]));
  const [child] = left(); assert.ok(child); t.after(() => { try { process.kill(child, 'SIGTERM'); } catch {} });
  process.kill(first.pid, 'SIGKILL'); process.kill(bridge, 'SIGKILL'); assert.ok(await until(() => !alive(first.pid) && !alive(bridge)));
  assert.ok(alive(child), 'something the bridge started is still there');
  const second = await supervise(fx); assert.ok(second.ran, second.said); assert.equal(fx.starts().length, 2); assert.ok(await until(fx.up));
  process.kill(second.pid, 'SIGTERM'); assert.ok(await until(() => !alive(second.pid)));
});

test('a killed supervisor leaves its bridge the only one, while it starts and when it is up', POSIX, async t => {
  const fx = await folder(t);
  for (const when of ['starting', 'up']) {
    const before = fx.starts().length, first = await supervise(fx);
    assert.ok(await until(() => fx.starts().length === before + 1)); const bridge = fx.starts()[before];
    if (when === 'up') assert.ok(await until(fx.up));
    process.kill(first.pid, 'SIGKILL'); assert.ok(await until(() => !alive(first.pid)));
    const second = await supervise(fx); assert.equal(second.ran, false, when); assert.match(second.said, /already running/);
    assert.ok(alive(bridge)); assert.equal(fx.starts().length, before + 1, `${when}: no second bridge`);
    process.kill(bridge, 'SIGKILL'); assert.ok(await until(() => !alive(bridge)));
    const third = await supervise(fx); assert.ok(third.ran, `${when}: free again at once`);
    process.kill(third.pid, 'SIGTERM'); assert.ok(await until(() => !alive(third.pid)));
  }
});

test('a lock file that cannot be opened stops the start and says why', POSIX, async t => {
  const fx = await folder(t), file = path.join(fx.data, 'bridge.lock');
  fs.mkdirSync(file); let run = await supervise(fx); assert.equal(run.ran, false); assert.equal(run.code, 1); assert.match(run.said, /not started, the lock file could not be opened/);
  fs.rmdirSync(file); fs.writeFileSync(file, '', { mode: 0o400 }); run = await supervise(fx); assert.equal(run.code, 1); assert.equal(fx.starts().length, 0);
  fs.rmSync(file); run = await supervise(fx); assert.ok(run.ran); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('code that is not the build of the window is not started, not even after a crash', POSIX, async t => {
  const fx = await folder(t), before = fx.hash();
  assert.notEqual(fx.press('0'.repeat(64)), 0); await sleep(300); assert.equal(fx.starts().length, 0);
  fs.writeFileSync(path.join(fx.profile, 'chrome/resources/egdesk-bridge-build.json'), JSON.stringify({ buildHash: before }) + '\n');
  assert.equal(fx.press(), 0); assert.ok(await until(fx.up));
  process.kill(fx.starts()[0], 'SIGKILL'); assert.ok(await until(() => fx.starts().length === 2), 'the same code is started again'); assert.ok(await until(fx.up));
  const supervisor = fx.owner();
  fs.appendFileSync(path.join(fx.root, 'helper/codex-bridge-server.mjs'), '\n// newer\n'); assert.notEqual(fx.hash(), before);
  process.kill(fx.starts()[1], 'SIGKILL'); assert.ok(await until(() => !alive(supervisor))); assert.equal(fx.starts().length, 2);
});

test('the launcher ends only an idle older bridge of the same folder and profile', POSIX, async t => {
  const fx = await folder(t), profilePath = fs.realpathSync(fx.profile), root = fs.realpathSync(fx.root);
  fs.writeFileSync(path.join(profilePath, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const good = { ok: true, port: fx.port, bridge: { buildHash: 'f'.repeat(64) }, ontology: { profileId: ontologyProfileId(profilePath), sqlite: inspectSqliteRuntime() }, process: { folderId: bridgeFolderId(root), work: 0, screens: 0 } };
  const say = value => fs.writeFileSync(path.join(fx.data, 'health.json'), JSON.stringify(value));
  const stop = extra => stopIdleOutdatedBridge({ profilePath, port: fx.port, folder: root, ...extra });
  assert.deepEqual(await stop(), { state: 'absent' });
  say(good); assert.equal(fx.press(), 0); assert.ok(await until(fx.up));
  const supervisor = fx.owner(), bridge = fx.starts()[0];
  for (const [change, why] of [[{ process: undefined }, /does not tell/], [{ process: { ...good.process, folderId: '0'.repeat(64) } }, /another folder/], [{ process: { ...good.process, work: 1 } }, /work is still running in it \(1\)/],
    [{ process: { ...good.process, work: null } }, /could not be read/], [{ process: { ...good.process, screens: 2 } }, /window is still open on it \(2\)/], [{ process: { ...good.process, pid: process.pid } }, /could not be confirmed/]]) {
    say({ ...good, ...change }); await assert.rejects(stop(), error => error.code === 'BRIDGE_BUILD_MISMATCH' && why.test(error.message));
  }
  say({ ...good, ontology: { ...good.ontology, profileId: '0'.repeat(64) } }); await assert.rejects(stop(), { code: 'BRIDGE_PROFILE_MISMATCH' });
  // A window arrives while the process is looked up.
  say(good); let looked = 0;
  await assert.rejects(stop({ lineOf: pid => { if (!looked++) say({ ...good, process: { ...good.process, screens: 1 } }); const line = spawnSync('/bin/ps', ['-ww', '-o', 'uid=,ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.match(/^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/s); return line && { uid: +line[1], ppid: +line[2], command: line[3] }; } }), /window is still open/);
  assert.ok(alive(bridge) && !fs.existsSync(path.join(fx.data, 'ended')), 'nothing was stopped so far');
  say(good); assert.deepEqual(await stop(), { state: 'absent' });
  assert.equal(fs.readFileSync(path.join(fx.data, 'ended'), 'utf8'), 'yes', 'ended the ordinary way'); assert.ok(!alive(bridge) && !alive(supervisor)); assert.equal(await fx.up(), null);
  // One that does not end is waited for, never killed.
  const signals = []; assert.equal(fx.press(), 0); assert.ok(await until(fx.up));
  await assert.rejects(stop({ stopMs: 400, signal: (pid, name) => signals.push(name) }), { code: 'BRIDGE_STOP_TIMEOUT' }); assert.deepEqual(signals, ['SIGTERM']);
  const launcher = fs.readFileSync(path.join(APP, 'scripts/run-firefox-mcp-target.sh'), 'utf8');
  assert.equal(launcher.match(/EGDESK_REPLACE_IDLE_BRIDGE=1/g).length, 1, 'only the first check, before any profile write');
  assert.ok(launcher.indexOf('EGDESK_REPLACE_IDLE_BRIDGE=1') < launcher.indexOf('--prepare-profile'));
});
