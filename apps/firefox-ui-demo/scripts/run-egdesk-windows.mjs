#!/usr/bin/env node
// Normal Windows launcher for the existing dedicated EG-Desk profile.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveCodexExecutable } from '../helper/egdesk-native-capabilities.mjs';
import { isOwnedAndPrivate } from '../helper/egdesk-private-files.mjs';
import { backoffDelayMs } from '../helper/codex-bridge-http.mjs';
import { computeBridgeBuildHash } from '../helper/egdesk-bridge-build.mjs';
import { pinnedNodeExecutable, PINNED_NODE_VERSION } from '../helper/egdesk-node-runtime.mjs';
import { assertPatchedSqliteRuntime, isPatchedSqliteVersion } from '../helper/egdesk-sqlite-runtime.mjs';
import { prepareOntologyProfileBinding, readOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const bridgeEntry = path.join(appRoot, 'helper', 'codex-bridge-server.mjs');
const MANAGED = '// EG-Desk normal Windows launch preferences.';
export const SUPERVISE_BRIDGE_FLAG = '--supervise-bridge';
const info = target => { try { return fs.lstatSync(target); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const hasBadPathChars = value => typeof value !== 'string' || !value || /[\r\n\0]/.test(value);
const within = (root, target) => {
  if (hasBadPathChars(root) || hasBadPathChars(target)) return false;
  const normRoot = path.resolve(root);
  const normTarget = path.resolve(target);
  const rel = path.relative(
    process.platform === 'win32' ? normRoot.toLowerCase() : normRoot,
    process.platform === 'win32' ? normTarget.toLowerCase() : normTarget,
  );
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};
const samePath = (a, b) => !hasBadPathChars(a) && !hasBadPathChars(b)
  && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
export const shouldRelaunchWithPinnedNode = (current, pinned) => !samePath(current, pinned);

export function normalFirefoxPreferences() {
  return new Map([
    ['toolkit.legacyUserProfileCustomizations.stylesheets', true],
    ['devtools.debugger.remote-enabled', false],
    ['devtools.debugger.prompt-connection', true],
    ['devtools.debugger.force-local', true],
    ['devtools.chrome.enabled', false],
    ['marionette.enabled', false],
    ['termsofuse.bypassNotification', false],
    ['widget.windows.window_occlusion_tracking.enabled', true],
    ['browser.shell.checkDefaultBrowser', false],
    ['browser.shell.skipDefaultBrowserCheckOnFirstRun', true],
    ['browser.startup.upgradeDialog.enabled', false],
    ['app.update.auto', false],
    ['app.update.enabled', false],
    ['app.update.doorhanger', false],
    ['app.update.silent', true],
    ['app.update.checkInstallTime', false],
    ['app.update.background.scheduling.enabled', false],
    ['app.update.notifyDuringDownload', false],
    ['app.update.auto.migrated', true],
    ['app.update.badgeWaitTime', 2147483647],
    ['app.update.promptWaitTime', 2147483647],
  ]);
}

export function mergeNormalPreferences(original) {
  const managed = normalFirefoxPreferences();
  const retained = original.split(/\r?\n/).filter(line => {
    if (line === MANAGED) return false;
    const key = line.match(/^\s*user_pref\(\s*["']([^"']+)["']\s*,/);
    return !key || !managed.has(key[1]);
  }).join('\n').replace(/\n*$/, '');
  return (retained ? retained + '\n\n' : '') + MANAGED + '\n' + [...managed]
    .map(([key, value]) => 'user_pref(' + JSON.stringify(key) + ', ' + JSON.stringify(value) + ');').join('\n') + '\n';
}

const retiredBoardDraftVariable = /^EGDESK_BOARD_AGENT_DRAFT_(API_KEY|MODEL)$/i;

export function normalChildEnvironment(env, { dataDir, codex, root, profile } = {}) {
  if (hasBadPathChars(profile) || !path.isAbsolute(profile)) throw new Error('A validated absolute Firefox profile is required');
  if (hasBadPathChars(dataDir) || hasBadPathChars(codex) || hasBadPathChars(root)) {
    throw new Error('Validated launcher paths are required for the child environment');
  }
  const sourceEnv = env && typeof env === 'object' ? env : {};
  const clean = Object.fromEntries(Object.entries(sourceEnv).filter(([key]) =>
    !retiredBoardDraftVariable.test(key) && !/^(?:EGDESK_QA_|EGDESK_BROWSER_FIXTURE_QA(?:_|$)|MOZ_REMOTE_ALLOW_SYSTEM_ACCESS$|MOZ_MARIONETTE$|EGDESK_MARIONETTE_PORT$|EGDESK_FIREFOX_PROFILE$|EGDESK_ONTOLOGY_PROFILE_PATH$|EGDESK_DATA_DIR$|EGDESK_CONTEXT_ROOTS$|EGDESK_CODEX_BIN$|EGDESK_CODEX_MODEL$|EGDESK_CODEX_EFFORT$|EGDESK_CODEX_DISABLE_MEMORIES$)/i.test(key)));
  return { ...clean, EGDESK_DATA_DIR: dataDir, EGDESK_CONTEXT_ROOTS: root, EGDESK_FIREFOX_PROFILE: profile,
    EGDESK_CODEX_BIN: codex, EGDESK_CODEX_DISABLE_MEMORIES: '1' };
}

export function persistentProfilePath(env = process.env) {
  return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
    'Mozilla', 'Firefox', 'Profiles', 'egdesk-windows-poc');
}

export function requestedNormalProfile(args, expected = persistentProfilePath()) {
  if (!Array.isArray(args) || hasBadPathChars(expected)) {
    throw new Error('Use no arguments or --profile with the exact dedicated egdesk-windows-poc path');
  }
  if (args.length === 0) return expected;
  if (args.length === 2 && args[0] === '--profile' && typeof args[1] === 'string' && !hasBadPathChars(args[1]) && args[1] === expected) return expected;
  throw new Error('Use no arguments or --profile with the exact dedicated egdesk-windows-poc path');
}

export function assertPersistentProfile(profile, { expected = persistentProfilePath(),
  temporaryRoot = os.tmpdir(), fileSystem = fs } = {}) {
  if (hasBadPathChars(profile) || !path.isAbsolute(profile)
      || path.resolve(profile) !== profile || profile !== expected) {
    throw new Error('Only the existing dedicated egdesk-windows-poc profile may be launched');
  }
  const stat = fileSystem.lstatSync(profile);
  if (!stat.isDirectory() || stat.isSymbolicLink() || fileSystem.realpathSync.native(profile) !== profile
      || within(path.resolve(temporaryRoot), profile) || path.basename(profile).startsWith('egdesk-chat-test-')) {
    throw new Error('The dedicated profile must be persistent, canonical and not linked or temporary');
  }
  return profile;
}

export function safeDestination(target, root) {
  if (hasBadPathChars(target) || hasBadPathChars(root)
      || !path.isAbsolute(target) || !path.isAbsolute(root)
      || path.resolve(target) !== target || path.resolve(root) !== root) {
    throw new Error('Managed destination escaped its dedicated directory');
  }
  if (!within(root, target) || target === root) throw new Error('Managed destination escaped its dedicated directory');
  for (let current = target; current !== root; ) {
    const stat = info(current);
    if (stat && (stat.isSymbolicLink() || fs.realpathSync.native(current) !== current
        || (stat.isFile() && stat.nlink !== 1))) throw new Error('Linked managed destination refused: ' + current);
    const next = path.dirname(current);
    if (next === current) throw new Error('Managed destination escaped its dedicated directory');
    current = next;
  }
  return info(target);
}

function powershell(script, extra = {}) {
  const executable = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { encoding: 'utf8', windowsHide: true, timeout: 10000,
      env: { ...process.env, PSModulePath: path.join(path.dirname(executable), 'Modules'), ...extra } }).trim();
}

export function windowsLockProbe(target) {
  return powershell("$ErrorActionPreference='Stop';try{$f=[IO.File]::Open($env:EGDESK_NORMAL_LOCK,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$f.Dispose();'unlocked'}catch [IO.IOException]{if(($_.Exception.HResult -band 65535) -in @(32,33)){'locked'}else{throw}}",
    { EGDESK_NORMAL_LOCK: target });
}

export function profileIsRunning(profile, probe = windowsLockProbe) {
  for (const name of ['parent.lock', '.parentlock', 'lock']) {
    const target = path.join(profile, name), stat = info(target);
    if (!stat) continue;
    if (name !== 'parent.lock' || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
      throw new Error('Unsafe or unexpected Firefox profile lock');
    }
    const result = probe(target);
    if (result === 'locked') return true;
    if (result !== 'unlocked') throw new Error('Firefox profile lock status could not be verified');
  }
  return false;
}

function writeManaged(target, content, root) {
  const stat = safeDestination(target, root);
  if (stat && !stat.isFile()) throw new Error('Managed file is not a regular file');
  const temporary = target + '.egdesk-' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.tmp';
  safeDestination(temporary, root);
  let created = false;
  try {
    fs.writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    created = true;
    safeDestination(target, root);
    fs.renameSync(temporary, target);
    created = false;
  } finally {
    if (created && info(temporary)) {
      try { fs.unlinkSync(temporary); } catch {}
    }
  }
}

export const BRIDGE_BUILD_MARKER = 'egdesk-bridge-build.json';

// RT-05: chrome/resources/egdesk-bridge-build.json {"buildHash"} is the helper
// build this overlay expects (what `node helper/egdesk-bridge-build.mjs`
// prints), so a bridge left running on older source is detected. A failure
// only warns and removes a stale marker; the launch goes on.
export function writeExpectedBridgeBuild(profile, { buildHash = computeBridgeBuildHash, warn = () => {} } = {}) {
  const target = path.join(profile, 'chrome', 'resources', BRIDGE_BUILD_MARKER);
  try {
    const value = buildHash();
    if (!/^[a-f0-9]{64}$/.test(value)) throw new Error('Bridge build hash is unavailable');
    writeManaged(target, JSON.stringify({ buildHash: value }) + '\n', profile);
    return value;
  } catch (error) {
    try { if (safeDestination(target, profile)?.isFile()) fs.unlinkSync(target); } catch {}
    warn('Expected bridge build marker was not written: ' + (error?.message || 'unknown error'));
    return null;
  }
}

export function synchronizeProfile(profile, { locked = profileIsRunning, overlay = path.join(appRoot, 'overlay'),
  buildHash = computeBridgeBuildHash, warn = () => {} } = {}) {
  if (locked(profile)) return false;
  const chrome = path.join(profile, 'chrome');
  const chromeInfo = safeDestination(chrome, profile);
  if (!chromeInfo?.isDirectory()) throw new Error('Existing EG-Desk chrome/loader directory is required');
  // Preflight every source/destination before performing any overlay write.
  function preflight(source, destination) {
    const sourceInfo = fs.lstatSync(source);
    if (sourceInfo.isSymbolicLink() || (!sourceInfo.isFile() && !sourceInfo.isDirectory())) {
      throw new Error('Linked or non-regular overlay source refused');
    }
    const destinationInfo = safeDestination(destination, profile);
    if (destinationInfo && sourceInfo.isDirectory() !== destinationInfo.isDirectory()) {
      throw new Error('Overlay source/destination type mismatch');
    }
    if (sourceInfo.isDirectory()) for (const name of fs.readdirSync(source)) {
      preflight(path.join(source, name), path.join(destination, name));
    }
  }
  for (const name of ['JS', 'CSS', 'resources']) preflight(path.join(overlay, name), path.join(chrome, name));
  const user = path.join(profile, 'user.js'), css = path.join(chrome, 'userChrome.css');
  for (const target of [user, css]) {
    const stat = safeDestination(target, profile);
    if (stat && !stat.isFile()) throw new Error('A managed profile file is not regular');
  }
  if (locked(profile)) return false;
  for (const name of ['JS', 'CSS', 'resources']) {
    if (locked(profile)) throw new Error('Firefox started during overlay synchronization; retry after closing it');
    fs.cpSync(path.join(overlay, name), path.join(chrome, name), { recursive: true, filter(source, destination) {
      preflight(source, destination);
      return true;
    } });
    if (locked(profile)) throw new Error('Firefox started during overlay synchronization; retry after closing it');
  }
  writeExpectedBridgeBuild(profile, { buildHash, warn });
  if (locked(profile)) throw new Error('Firefox started before preference synchronization');
  writeManaged(user, mergeNormalPreferences(info(user) ? fs.readFileSync(user, 'utf8') : ''), profile);
  const imports = fs.readdirSync(path.join(overlay, 'CSS')).filter(name => name.endsWith('.uc.css')).sort();
  const original = info(css) ? fs.readFileSync(css, 'utf8') : '';
  const retained = original.split(/\r?\n/).filter(line => !imports.some(name =>
    /^\s*@import\b/.test(line) && (line.includes('"CSS/' + name + '"') || line.includes("'CSS/" + name + "'")))).join('\n');
  writeManaged(css, imports.map(name => '@import url(' + JSON.stringify('CSS/' + name) + ');').join('\n')
    + '\n' + retained.replace(/^\n+/, ''), profile);
  return true;
}

function safeBridgeSqlite(runtime) {
  return runtime?.nodeVersion === PINNED_NODE_VERSION && runtime.patched === true && runtime.supported === true
    && runtime.error === null && isPatchedSqliteVersion(runtime.sqliteVersion);
}

export function assertHealthyBridge(health, state, expectedOntologyProfileId, expectedBuildHash) {
  if (!health || health.ok !== true || health.fixture === true || health.port !== 39218
      || health.appServerReady !== true || health.chatStorageReady !== true
      || health.native?.schemaMatch !== true || health.native?.qaReadOnly !== true
      || health.memoryIsolation?.status !== 'verified-disabled'
      || state?.provider !== 'codex' || state.protocolVersion !== 1
      || state.appServerReady !== true || state.chatStorageReady !== true
      || state.native?.contractFingerprint !== health.native.contractFingerprint
      || !/^[a-f0-9]{64}$/.test(health.native.contractFingerprint || '')) {
    throw new Error('Port 39218 does not expose a ready compatible EG-Desk production bridge');
  }
  if (!/^[a-f0-9]{64}$/.test(expectedOntologyProfileId || '')
      || health.ontology?.profileId !== expectedOntologyProfileId || typeof health.ontology?.ready !== 'boolean') {
    throw new Error('Port 39218 does not expose ontology bound to the expected Firefox profile');
  }
  if (!/^[a-f0-9]{64}$/.test(expectedBuildHash || '') || state.bridge?.buildHash !== expectedBuildHash
      || state.bridge?.sourceMismatch === true) {
    throw new Error('Port 39218 belongs to a different or unknown EG-Desk bridge build');
  }
  if (!safeBridgeSqlite(health.ontology.sqlite) || health.node?.version !== PINNED_NODE_VERSION
      || health.node?.sqliteBuiltin !== true || health.node?.sqliteVersion !== health.ontology.sqlite.sqliteVersion) {
    throw new Error('Port 39218 uses an unsafe or unverifiable Node/SQLite runtime');
  }
  return true;
}

function splitCommandLineTokens(commandLine) {
  if (hasBadPathChars(commandLine)) return null;
  const tokens = [];
  let i = 0;
  const len = commandLine.length;
  while (i < len) {
    while (i < len && (commandLine[i] === ' ' || commandLine[i] === '\t')) i += 1;
    if (i >= len) break;
    let token = '';
    if (commandLine[i] === '"') {
      i += 1;
      let closed = false;
      while (i < len) {
        if (commandLine[i] === '"') {
          i += 1;
          closed = true;
          break;
        }
        token += commandLine[i++];
      }
      if (!closed) return null;
      if (i < len && commandLine[i] !== ' ' && commandLine[i] !== '\t') return null;
    } else {
      while (i < len && commandLine[i] !== ' ' && commandLine[i] !== '\t') {
        if (commandLine[i] === '"') return null;
        token += commandLine[i++];
      }
    }
    tokens.push(token);
  }
  return tokens;
}

export function validateBridgeReceipt(receipt, identity, { root, dataDir, node, profile, entry = bridgeEntry } = {}) {
  const tokens = splitCommandLineTokens(identity?.commandLine);
  return receipt?.kind === 'egdesk-normal-windows-bridge-v2'
    && Number.isSafeInteger(receipt.pid) && receipt.pid >= 1
    && identity?.pid === receipt.pid
    && typeof receipt.startTime === 'string' && receipt.startTime.trim().length > 0
    && identity.startTime === receipt.startTime && samePath(receipt.repoRoot, root)
    && samePath(receipt.dataDir, dataDir) && samePath(receipt.node, node) && samePath(receipt.firefoxProfile, profile)
    && samePath(identity.executable, node)
    && Array.isArray(tokens) && tokens.length === 2
    && samePath(tokens[0], node) && samePath(tokens[1], entry);
}

function windowsProcessIdentity(pid = null) {
  if (pid != null && (!Number.isSafeInteger(pid) || pid < 1)) throw new Error('Invalid launcher process identity');
  const script = "$ErrorActionPreference='Stop';$p=$null;"
    + (pid == null
      ? "$owners=@(Get-NetTCPConnection -LocalPort 39218 -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique);if($owners.Count -eq 1){$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$owners[0])}elseif($owners.Count -gt 1){throw 'Ambiguous bridge port owner'};"
      : "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:EGDESK_NORMAL_PID);")
    + "if($null -eq $p){'null'}else{[pscustomobject]@{pid=[int]$p.ProcessId;startTime=$p.CreationDate.ToUniversalTime().ToString('o');executable=$p.ExecutablePath;commandLine=$p.CommandLine}|ConvertTo-Json -Compress}";
  return JSON.parse(powershell(script, pid == null ? {} : { EGDESK_NORMAL_PID: String(pid) }));
}

async function readBoundedText(response, limit = 1024 * 1024) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new Error('Bridge metadata exceeded its bound');
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > limit) {
          try { await reader.cancel(); } catch {}
          throw new Error('Bridge metadata exceeded its bound');
        }
        chunks.push(buf);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > limit) throw new Error('Bridge metadata exceeded its bound');
  return text;
}

export async function readBridge({ expectedOntologyProfileId, ontologyToken, expectedBuildHash } = {}, { fetchImpl = fetch } = {}) {
  if (!/^[a-f0-9]{64}$/.test(expectedOntologyProfileId || '') || !/^[a-f0-9]{64}$/.test(ontologyToken || '')) {
    throw new Error('Expected ontology profile binding is required');
  }
  const get = async (route, headers = {}) => {
    const response = await fetchImpl('http://127.0.0.1:39218' + route,
      { redirect: 'error', signal: AbortSignal.timeout(1800), headers });
    const text = await readBoundedText(response, 1024 * 1024);
    let body;
    try { body = JSON.parse(text); } catch { throw new Error('Bridge metadata is invalid'); }
    if (!response.ok && !(route === '/ontology/health' && response.status === 503
        && body?.code === 'ONTOLOGY_STORE_UNAVAILABLE')) {
      throw new Error(route === '/ontology/health' ? 'Ontology profile authentication failed' : 'Unexpected bridge HTTP status');
    }
    return body;
  };
  const [health, state] = await Promise.all([get('/health'), get('/v1/state')]);
  // Do not send the profile token until the public identity, build and actual
  // SQLite version have been checked for the receipt-verified port owner.
  assertHealthyBridge(health, state, expectedOntologyProfileId, expectedBuildHash);
  const ontology = await get('/ontology/health', {
    'x-egdesk-ontology-profile': expectedOntologyProfileId, 'x-egdesk-ontology-token': ontologyToken,
  });
  const unavailable = ontology?.code === 'ONTOLOGY_STORE_UNAVAILABLE';
  if (!unavailable && (ontology?.profileId !== expectedOntologyProfileId || typeof ontology?.ready !== 'boolean'
      || !safeBridgeSqlite(ontology.sqlite) || ontology.sqlite.sqliteVersion !== health.ontology.sqlite.sqliteVersion)) {
    throw new Error('Authenticated ontology profile or runtime did not match the bridge');
  }
  return { health, state, ontologyAuthenticated: true, ontologyReady: !unavailable && ontology.ready };
}

export async function waitForHealthyBridge({ binding, expectedBuildHash, verifyOwner, read = readBridge, now = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)), timeoutMs = 45000 } = {}) {
  if (!/^[a-f0-9]{64}$/.test(binding?.profileId || '') || !/^[a-f0-9]{64}$/.test(binding?.token || '')) {
    throw new Error('Expected ontology profile binding is required');
  }
  if (!/^[a-f0-9]{64}$/.test(expectedBuildHash || '') || typeof verifyOwner !== 'function') {
    throw new Error('Expected bridge build and owner verification are required');
  }
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error('Bridge startup timeout must be a finite non-negative number');
  }
  const deadline = now() + timeoutMs;
  let lastError;
  do {
    try {
      if (await verifyOwner() !== true) throw new Error('Bridge owner verification failed');
      const result = await read({ expectedOntologyProfileId: binding.profileId, ontologyToken: binding.token, expectedBuildHash });
      assertHealthyBridge(result.health, result.state, binding.profileId, expectedBuildHash);
      if (result.ontologyAuthenticated !== true) throw new Error('Ontology profile authentication was not verified');
      return result;
    } catch (error) { lastError = error; }
    if (now() >= deadline) break;
    await pause(Math.max(0, Math.min(600, deadline - now())));
  } while (now() < deadline);
  throw new Error('EG-Desk bridge did not become ready within ' + timeoutMs + 'ms: ' + (lastError?.message || 'offline'));
}

async function requireFreePort(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('Required EG-Desk port ' + port + ' is occupied; no existing process was stopped')));
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}

function resolveInstalledCodex(env) {
  let executable;
  try { executable = resolveCodexExecutable(env); } catch {}
  const temporary = candidate => candidate && (within(path.resolve(os.tmpdir()), candidate)
    || within(path.join(repoRoot, '.tmp'), candidate));
  if (temporary(executable)) executable = null;
  if (!executable) try { executable = resolveCodexExecutable({ ...env, EGDESK_CODEX_BIN: '' }); } catch {}
  if (temporary(executable)) executable = null;
  const nativeDirectory = path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'OpenAI', 'Codex', 'bin');
  if (!executable && info(nativeDirectory)?.isDirectory()) {
    executable = fs.readdirSync(nativeDirectory).map(name => path.join(nativeDirectory, name, 'codex.exe'))
      .filter(item => info(item)?.isFile()).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  }
  if (!executable || !path.isAbsolute(executable) || path.basename(executable).toLowerCase() !== 'codex.exe'
      || !info(executable)?.isFile() || temporary(executable)) throw new Error('An installed native Codex executable is required; QA tool copies are refused');
  return fs.realpathSync.native(executable);
}

export function ensureStorage(directory) {
  if (hasBadPathChars(directory) || !path.isAbsolute(directory) || path.resolve(directory) !== directory) {
    throw new Error('Linked or unsafe persistent launcher storage refused');
  }
  for (let target = directory; target !== path.dirname(target); target = path.dirname(target)) {
    const stat = info(target);
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory() || fs.realpathSync.native(target) !== target)) {
      throw new Error('Linked or unsafe persistent launcher storage refused');
    }
  }
  if (!info(directory)) {
    // Apply the private descriptor at creation. Never tighten an existing
    // user directory or inherit LocalAppData's broader read permissions.
    powershell(`$ErrorActionPreference='Stop';
$target=$env:EGDESK_NORMAL_STORAGE;
if(Test-Path -LiteralPath $target){throw 'Storage was created concurrently; retry'};
$self=[Security.Principal.WindowsIdentity]::GetCurrent().User;
$acl=New-Object Security.AccessControl.DirectorySecurity;
$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner($self);
foreach($sid in @($self.Value,'S-1-5-18','S-1-5-32-544')){
$rule=New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.SecurityIdentifier]$sid,[Security.AccessControl.FileSystemRights]::FullControl,([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow);
$acl.AddAccessRule($rule)};
[void][IO.Directory]::CreateDirectory($target,$acl);`, { EGDESK_NORMAL_STORAGE: directory });
  }
  const canonical = fs.realpathSync.native(directory);
  if (!isOwnedAndPrivate(canonical, fs.lstatSync(canonical), 0o077)) {
    throw new Error('Persistent launcher storage must already be private to this user');
  }
  return canonical;
}

async function detached(executable, args, env, cwd, output) {
  const fd = fs.openSync(output, 'a', 0o600);
  try {
    const child = spawn(executable, args, { env, cwd, detached: true, windowsHide: true,
      shell: false, stdio: ['ignore', fd, fd] });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    return child.pid;
  } finally { fs.closeSync(fd); }
}

const appendEvent = logPath => (event, message = '') => fs.appendFileSync(logPath,
  JSON.stringify({ at: new Date().toISOString(), event, message }) + '\n', { mode: 0o600 });

// Keeps the bridge running. start() runs one bridge and resolves with its exit
// code. Exit 0 is the bridge's own clean stop (shutdown signal, or another
// bridge already owns :39218) and ends the loop; any other exit starts it
// again after 1s, 2s, 4s … (at most 30s, jittered). A run of stableMs or longer
// clears the count; more than maxRestarts failures in a row stops trying.
// stop() ends the loop without signalling the running bridge or anything else.
export function superviseBridge({ start, maxRestarts = 8, stableMs = 60000, now = Date.now,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)), delay = backoffDelayMs, log = () => {} } = {}) {
  if (typeof start !== 'function') throw new Error('Bridge supervisor requires a start function');
  const limit = Number.isInteger(maxRestarts) && maxRestarts >= 0 ? maxRestarts : 8;
  const stable = typeof stableMs === 'number' && Number.isFinite(stableMs) && stableMs > 0 ? stableMs : 60000;
  let stopping = false, stopped;
  const stopRequest = new Promise(resolve => { stopped = resolve; });
  const done = (async () => {
    let failures = 0;
    for (;;) {
      const startedAt = now();
      let code;
      try { code = await start(); } catch { code = null; }
      if (stopping) return { status: 'stopped', code, failures };
      if (code === 0) return { status: 'exited', code, failures };
      if (now() - startedAt >= stable) failures = 0;
      failures += 1;
      if (failures > limit) return { status: 'gave-up', code, failures };
      let rawWait;
      try { rawWait = delay(failures); } catch { rawWait = 1000; }
      const wait = typeof rawWait === 'number' && Number.isFinite(rawWait) && rawWait >= 0 ? rawWait : 1000;
      log('bridge-restart', 'exit ' + code + '; restart ' + failures + '/' + limit + ' in ' + wait + 'ms');
      await Promise.race([pause(wait), stopRequest]);
      if (stopping) return { status: 'stopped', code, failures };
    }
  })();
  return { done, stop() { stopping = true; stopped(); } };
}

// Started detached by launchNormalWindows. Each bridge it starts is detached
// too, so the bridge outlives a closed supervisor, and gets a fresh receipt so
// the next launch can still prove it owns the running bridge.
export async function superviseWindowsBridge() {
  if (process.platform !== 'win32') throw new Error('The EG-Desk bridge supervisor runs only under the Windows launcher');
  assertPinnedWindowsRuntime();
  const profile = assertPersistentProfile(requestedNormalProfile([]));
  if (process.env.EGDESK_FIREFOX_PROFILE !== profile) throw new Error('The bridge supervisor requires the validated Firefox profile');
  readOntologyProfileBinding(profile);
  const dataDir = ensureStorage(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EG-Desk'));
  const logs = ensureStorage(path.join(dataDir, 'logs'));
  const logPath = path.join(logs, 'windows-launcher.log');
  const output = path.join(logs, 'codex-bridge.log');
  const receiptPath = path.join(logs, 'windows-bridge-receipt.json');
  for (const target of [logPath, output, receiptPath]) safeDestination(target, dataDir);
  const log = appendEvent(logPath);
  const root = fs.realpathSync.native(repoRoot), node = fs.realpathSync.native(process.execPath);
  const start = () => new Promise((resolve, reject) => {
    const fd = fs.openSync(output, 'a', 0o600);
    let child;
    try {
      child = spawn(process.execPath, [bridgeEntry], { env: process.env, cwd: root, detached: true,
        windowsHide: true, shell: false, stdio: ['ignore', fd, fd] });
    } finally { fs.closeSync(fd); }
    child.once('error', reject);
    child.once('exit', code => resolve(code));
    child.once('spawn', () => {
      try {
        const identity = windowsProcessIdentity(child.pid);
        if (!identity?.startTime) throw new Error('Started bridge identity is unavailable');
        writeManaged(receiptPath, JSON.stringify({ kind: 'egdesk-normal-windows-bridge-v2',
          pid: child.pid, startTime: identity.startTime, repoRoot: root, dataDir, node, firefoxProfile: profile }) + '\n', dataDir);
        log('bridge-started');
      } catch (error) { log('bridge-receipt-failed', error.message); }
    });
  });
  const supervisor = superviseBridge({ start, log });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.once(signal, () => {
    supervisor.stop();
    log('bridge-supervisor-stopped', 'the running bridge was left running');
    process.exit(0);
  });
  const result = await supervisor.done;
  log('bridge-supervisor-' + result.status, 'exit ' + result.code);
  return result;
}

export async function launchNormalWindows({ args = process.argv.slice(2) } = {}) {
  if (process.platform !== 'win32') throw new Error('This EG-Desk launcher requires Windows');
  assertPinnedWindowsRuntime();
  const dataDir = ensureStorage(path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'EG-Desk'));
  const logs = ensureStorage(path.join(dataDir, 'logs'));
  const logPath = path.join(logs, 'windows-launcher.log');
  safeDestination(logPath, dataDir);
  const log = appendEvent(logPath);
  let claim = null;
  try {
    const profile = assertPersistentProfile(requestedNormalProfile(args));
    if (profileIsRunning(profile)) { log('already-running'); return { status: 'already-running', profile }; }
    const firefox = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Mozilla Firefox', 'firefox.exe');
    if (!info(firefox)?.isFile()) throw new Error('Installed Firefox was not found');
    const claimPath = path.join(logs, 'windows-launch-in-progress.json');
    safeDestination(claimPath, dataDir);
    if (info(claimPath)) {
      const previous = JSON.parse(fs.readFileSync(claimPath, 'utf8'));
      const owner = windowsProcessIdentity(previous.pid);
      if (owner?.startTime === previous.startTime && samePath(owner.executable, process.execPath)) {
        log('launch-in-progress'); return { status: 'launch-in-progress', profile };
      }
      fs.unlinkSync(claimPath);
    }
    const self = windowsProcessIdentity(process.pid);
    if (!self?.startTime) throw new Error('Launcher process identity could not be verified');
    claim = { path: claimPath, bytes: JSON.stringify({ pid: process.pid, startTime: self.startTime }) };
    try { fs.writeFileSync(claim.path, claim.bytes, { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      claim = null;
      if (error.code === 'EEXIST') { log('launch-in-progress'); return { status: 'launch-in-progress', profile }; }
      throw error;
    }
    const root = fs.realpathSync.native(repoRoot);
    const codex = resolveInstalledCodex(process.env);
    const env = normalChildEnvironment(process.env, { dataDir, codex, root, profile });
    const receiptPath = path.join(logs, 'windows-bridge-receipt.json');
    safeDestination(receiptPath, dataDir);
    const expected = { root, dataDir, node: fs.realpathSync.native(process.execPath), profile };
    const owner = windowsProcessIdentity();
    if (owner) {
      const receipt = info(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null;
      if (!validateBridgeReceipt(receipt, owner, expected)) throw new Error('An existing bridge is not owned by this persistent launcher; close it separately before launching EG-Desk');
    } else {
      await Promise.all([requireFreePort(39218), requireFreePort(39219)]);
    }
    if (profileIsRunning(profile)) { log('already-running'); return { status: 'already-running', profile }; }
    // Capture the profile's graph and binding before starting the bridge or
    // synchronizing overlay resources; never log the binding token.
    const ontologyBinding = prepareOntologyProfileBinding({ profilePath: profile, dataDir });
    const expectedBuildHash = computeBridgeBuildHash();
    const verifyOwner = () => {
      const receipt = info(receiptPath) ? JSON.parse(fs.readFileSync(receiptPath, 'utf8')) : null;
      if (!validateBridgeReceipt(receipt, windowsProcessIdentity(), expected)) throw new Error('Bridge port is not owned by this persistent launcher');
      return true;
    };
    if (profileIsRunning(profile)) { log('already-running'); return { status: 'already-running', profile }; }
    if (owner) {
      const bridge = await waitForHealthyBridge({ binding: ontologyBinding, expectedBuildHash, verifyOwner });
      if (!bridge.ontologyReady) log('ontology-unavailable', 'browser launch continues');
      log('reused-owned-bridge');
    } else {
      const output = path.join(logs, 'codex-bridge.log');
      safeDestination(output, dataDir);
      // The supervisor starts the bridge, writes its receipt and starts it
      // again after an unexpected exit.
      const pid = await detached(process.execPath, [fileURLToPath(import.meta.url), SUPERVISE_BRIDGE_FLAG], env, root, output);
      if (!windowsProcessIdentity(pid)?.startTime) throw new Error('Started bridge supervisor is unavailable; inspect codex-bridge.log');
      const bridge = await waitForHealthyBridge({ binding: ontologyBinding, expectedBuildHash, verifyOwner });
      if (!bridge.ontologyReady) log('ontology-unavailable', 'browser launch continues');
      log('started-owned-bridge');
    }
    if (profileIsRunning(profile) || !synchronizeProfile(profile, { warn: message => log('bridge-build-marker-failed', message) })) {
      log('already-running'); return { status: 'already-running', profile };
    }
    if (profileIsRunning(profile)) { log('already-running'); return { status: 'already-running', profile }; }
    const output = path.join(logs, 'firefox.log');
    safeDestination(output, dataDir);
    const pid = await detached(firefox, ['-profile', profile, '--no-remote', '--purgecaches', 'about:blank'],
      env, root, output);
    log('launched-firefox');
    return { status: 'launched', profile, pid, logPath };
  } catch (error) {
    log('failed', error.message);
    throw new Error(error.message + ' (log: ' + logPath + ')');
  } finally {
    if (claim && info(claim.path) && fs.readFileSync(claim.path, 'utf8') === claim.bytes) fs.unlinkSync(claim.path);
  }
}

function assertPinnedWindowsRuntime() {
  const expected = pinnedNodeExecutable({ platform: 'win32' });
  if (!fs.existsSync(expected) || !samePath(fs.realpathSync.native(expected), fs.realpathSync.native(process.execPath))) {
    throw new Error('Start the Windows launcher with the pinned project Node runtime');
  }
  const runtime = assertPatchedSqliteRuntime();
  if (runtime.nodeVersion !== PINNED_NODE_VERSION) throw new Error('Node version does not match the project pin');
}

async function windowsEntrypoint() {
  // Before pinned re-exec, probes and children. Windows env names ignore case.
  for (const key of Object.keys(process.env)) {
    if (retiredBoardDraftVariable.test(key)) delete process.env[key];
  }
  if (process.platform === 'win32') {
    const expected = pinnedNodeExecutable({ platform: 'win32' });
    if (!fs.existsSync(expected)) throw new Error(`Pinned project Node is missing; run node "${path.join(appRoot, 'scripts', 'install-egdesk-node.mjs')}" first`);
    if (shouldRelaunchWithPinnedNode(fs.realpathSync.native(process.execPath), fs.realpathSync.native(expected))) {
      const child = spawn(expected, [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
        { stdio: 'inherit', windowsHide: true, shell: false });
      const status = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve(signal ? 1 : code));
      });
      process.exitCode = status ?? 1;
      return;
    }
  }
  const result = await (process.argv[2] === SUPERVISE_BRIDGE_FLAG ? superviseWindowsBridge() : launchNormalWindows());
  process.stdout.write(JSON.stringify(result) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  windowsEntrypoint().catch(error => { console.error(error.message); process.exitCode = 1; });
}
