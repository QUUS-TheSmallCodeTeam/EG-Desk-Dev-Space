#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EGDESK_APP_ROOT, PINNED_NODE_VERSION, nodeDistributionName, pinnedNodeExecutable } from '../helper/egdesk-node-runtime.mjs';

// SHA-256 values from https://nodejs.org/dist/v24.22.1/SHASUMS256.txt.
// A pin change requires a separately verified checksum for every distribution.
const CHECKSUMS = Object.freeze({
  'node-v24.22.1-darwin-arm64.tar.gz': '89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7',
  'node-v24.22.1-darwin-x64.tar.gz': 'd132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035',
  'node-v24.22.1-linux-arm64.tar.gz': '33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3',
  'node-v24.22.1-linux-x64.tar.gz': 'eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c',
  'node-v24.22.1-win-arm64.zip': 'a0c807319fede24c4a0d8f84564c82a619bd313b16b10c007c383c2609e99171',
  'node-v24.22.1-win-x64.zip': 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5',
});

export function nodeDistribution({ platform = process.platform, arch = process.arch } = {}) {
  const name = nodeDistributionName({ platform, arch });
  const filename = name + (platform === 'win32' ? '.zip' : '.tar.gz');
  const sha256 = Object.hasOwn(CHECKSUMS, filename) ? CHECKSUMS[filename] : null;
  if (!sha256) throw new Error(`No verified Node checksum for ${filename}`);
  return { name, filename, sha256, url: `https://nodejs.org/dist/v${PINNED_NODE_VERSION}/${filename}` };
}

export async function sha256File(filename) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;

async function downloadArchive(url, destination) {
  const response = await new Promise((resolve, reject) => {
    const request = https.get(url, resolve);
    request.on('error', reject);
    request.setTimeout(120000, () => request.destroy(new Error('Node download timed out')));
  });
  if (response.statusCode !== 200) {
    response.resume();
    throw new Error(`Node download failed with HTTP ${response.statusCode}`);
  }
  const declared = Number(response.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_ARCHIVE_BYTES) {
    response.resume();
    throw new Error(`Node archive exceeds size limit (${declared} bytes)`);
  }
  let received = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > MAX_ARCHIVE_BYTES) {
        callback(new Error(`Node archive exceeded ${MAX_ARCHIVE_BYTES} bytes`));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(response, limiter, fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
}

function safeDirectory(directory) {
  try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe runtime cache directory: ${directory}`);
}

function assertSafeExecutablePath(rootDir, executablePath, platform, label) {
  if (platform !== 'win32') {
    const binDir = path.join(rootDir, 'bin');
    let binStat = null;
    try { binStat = fs.lstatSync(binDir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (binStat && (!binStat.isDirectory() || binStat.isSymbolicLink())) {
      throw new Error(`Unsafe ${label} directory: ${binDir}`);
    }
  }
  let execStat = null;
  try { execStat = fs.lstatSync(executablePath); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (execStat && (!execStat.isFile() || execStat.isSymbolicLink())) {
    throw new Error(`Unsafe ${label}: ${executablePath}`);
  }
}

function validateArchiveEntries(archive, expectedRoot) {
  const listing = execFileSync('tar', ['-tf', archive], { encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const prefix = `${expectedRoot}/`;
  for (const rawLine of listing.split(/\r?\n/)) {
    const entry = rawLine.trim();
    if (!entry) continue;
    if (entry.includes('\0') || entry.startsWith('/') || entry.startsWith('\\') || /^[A-Za-z]:/.test(entry)) {
      throw new Error(`Unsafe archive member path: ${entry}`);
    }
    const normalized = entry.replaceAll('\\', '/');
    const segments = normalized.split('/');
    if (segments.includes('..')) throw new Error(`Archive path traversal refused: ${entry}`);
    if (normalized !== expectedRoot && !normalized.startsWith(prefix)) {
      throw new Error(`Archive member escaped expected root ${expectedRoot}: ${entry}`);
    }
  }
}

export function verifyPinnedNode(executable) {
  const guard = fileURLToPath(new URL('../helper/egdesk-sqlite-runtime.mjs', import.meta.url));
  const script = `import { pathToFileURL } from 'node:url';
    const { assertPatchedSqliteRuntime } = await import(pathToFileURL(process.argv[1]).href);
    const runtime = assertPatchedSqliteRuntime();
    if (runtime.nodeVersion !== process.argv[2]) throw new Error('Node version does not match the project pin');
    console.log(JSON.stringify(runtime));`;
  const result = spawnSync(executable, ['--input-type=module', '-e', script, guard, PINNED_NODE_VERSION],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (result.error || result.status !== 0) {
    throw new Error(`The pinned Node runtime could not be verified at ${executable}: ${result.error?.message || result.stderr?.trim() || `exit ${result.status}`}`);
  }
  try { return JSON.parse(result.stdout.trim()); }
  catch { throw new Error(`Unexpected runtime verification output from ${executable}`); }
}

export async function installPinnedNode({ appRoot = EGDESK_APP_ROOT, platform = process.platform, arch = process.arch,
  download = downloadArchive } = {}) {
  const resolvedRoot = path.resolve(appRoot);
  const artifact = nodeDistribution({ platform, arch });
  const tmp = path.join(resolvedRoot, '.tmp'), cache = path.join(tmp, 'node-runtime');
  safeDirectory(tmp);
  safeDirectory(cache);
  const destination = path.join(cache, artifact.name);
  const executable = pinnedNodeExecutable({ appRoot: resolvedRoot, platform, arch });
  const lock = path.join(cache, `.install-${artifact.name}.lock`);
  try { fs.mkdirSync(lock, { mode: 0o700 }); } catch (error) {
    if (error.code === 'EEXIST') throw new Error(`Node installation is already locked: ${lock}`);
    throw error;
  }
  let stage;
  try {
    let existing = null;
    try { existing = fs.lstatSync(destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing) {
      if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error(`Unsafe existing runtime directory: ${destination}`);
      assertSafeExecutablePath(destination, executable, platform, 'existing runtime executable');
      return { status: 'already-present', executable, runtime: verifyPinnedNode(executable), archiveSha256: null };
    }
    stage = fs.mkdtempSync(path.join(cache, '.download-'));
    const archive = path.join(stage, artifact.filename);
    await download(artifact.url, archive);
    const archiveStat = fs.lstatSync(archive);
    if (!archiveStat.isFile() || archiveStat.isSymbolicLink()) throw new Error(`Unsafe downloaded archive: ${archive}`);
    const actualSha256 = await sha256File(archive);
    if (actualSha256 !== artifact.sha256) throw new Error(`Node archive checksum mismatch for ${artifact.filename}`);
    validateArchiveEntries(archive, artifact.name);
    // Extraction is performed only after checking the entire official archive.
    execFileSync('tar', ['-xf', archive, '-C', stage], { stdio: 'pipe', windowsHide: true });
    const extracted = path.join(stage, artifact.name);
    const extractedStat = fs.lstatSync(extracted);
    if (!extractedStat.isDirectory() || extractedStat.isSymbolicLink()) throw new Error(`Unsafe extracted runtime directory: ${extracted}`);
    const stagedExecutable = path.join(extracted, ...(platform === 'win32' ? ['node.exe'] : ['bin', 'node']));
    assertSafeExecutablePath(extracted, stagedExecutable, platform, 'staged runtime executable');
    const runtime = verifyPinnedNode(stagedExecutable);
    // mkdir is exclusive: never replace a pre-existing runtime directory.
    fs.mkdirSync(destination);
    try {
      for (const entry of fs.readdirSync(extracted)) {
        fs.cpSync(path.join(extracted, entry), path.join(destination, entry),
          { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
      }
    }
    catch (error) { throw new Error(`Runtime copy failed; inspect the incomplete directory ${destination}: ${error.message}`); }
    return { status: 'installed', executable, runtime, archiveSha256: actualSha256 };
  } finally {
    try {
      if (stage) fs.rmSync(stage, { recursive: true, force: true });
    } finally {
      try { fs.rmdirSync(lock); } catch {}
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installPinnedNode().then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
