// Shared in-process + cross-process disk cache for immutable `git show <hash>:<path>` reads in tests.
// Only fixed commit hashes ([0-9a-f]{7,40}) are cached; mutable refs (HEAD, branches, tags, worktree) bypass cache.
// Uses atomic writeFile + rename under TMPDIR/egdesk-git-show-cache/ with commit tree -> blob SHA deduplication
// so unchanged files across different commits share a single immutable blob entry.
// Preserves exact byte identity and EGUARD (guard.mjs) error propagation.

import { execFileSync as nodeExecFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PINNED_COMMIT_RE = /^[0-9a-f]{7,40}$/;
const DEFAULT_MAX_BUFFER = 1 << 28;
const CACHE_SUBDIR = 'egdesk-git-show-cache';

const memoryCache = new Map();
const blobMemoryCache = new Map();
const treeMemoryCache = new Map();
const repoRootCache = new Map();
let tmpSeq = 0;

export function isPinnedCommitHash(commit) {
  return typeof commit === 'string' && PINNED_COMMIT_RE.test(commit);
}

function toDirPath(cwd) {
  if (!cwd) return process.cwd();
  if (cwd instanceof URL) return fileURLToPath(cwd);
  return path.resolve(String(cwd));
}

export function resolveGitRepoRoot(startDir = process.cwd()) {
  const absStart = toDirPath(startDir);
  if (repoRootCache.has(absStart)) return repoRootCache.get(absStart);
  let dir = absStart;
  while (true) {
    let found = false;
    try {
      found = fs.existsSync(path.join(dir, '.git'));
    } catch {
      return null;
    }
    if (found) {
      repoRootCache.set(absStart, dir);
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function normalizeGitRelPath(repoRoot, cwdDir, relPath) {
  if (typeof relPath !== 'string' || !relPath) return '';
  const slashed = relPath.replace(/\\/g, '/');
  if (repoRoot && (slashed.startsWith('./') || slashed.startsWith('../'))) {
    const abs = path.resolve(cwdDir || repoRoot, slashed);
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel;
    }
  }
  if (!slashed.startsWith('/') && !slashed.startsWith('./') && !slashed.startsWith('../')) {
    const normalized = path.posix.normalize(slashed);
    if (!normalized.startsWith('..')) return normalized;
  }
  return slashed;
}

export function getGitShowCacheKey(repoRoot, commit, relPath) {
  return crypto
    .createHash('sha256')
    .update(`${repoRoot}\0${commit}:${relPath}`)
    .digest('hex');
}

function getTreeCacheKey(repoRoot, commit) {
  return crypto
    .createHash('sha256')
    .update(`${repoRoot}\0tree:${commit}`)
    .digest('hex');
}

function getBlobCacheKey(repoRoot, blobSha) {
  return crypto
    .createHash('sha256')
    .update(`${repoRoot}\0blob:${blobSha}`)
    .digest('hex');
}

export function getGitShowCacheDir(options = {}) {
  if (options.cacheDir) return path.resolve(String(options.cacheDir));
  if (process.env.EGDESK_GIT_SHOW_CACHE_DIR) {
    return path.resolve(process.env.EGDESK_GIT_SHOW_CACHE_DIR);
  }
  return path.join(process.env.TMPDIR || os.tmpdir(), CACHE_SUBDIR);
}

export function clearGitShowMemoryCache() {
  memoryCache.clear();
  blobMemoryCache.clear();
  treeMemoryCache.clear();
  repoRootCache.clear();
}

function isCacheDisabled(options) {
  if (options.noCache === true) return true;
  const flag = process.env.EGDESK_GIT_SHOW_CACHE;
  return flag === '0' || flag === 'off' || flag === 'false';
}

function isGuardedDefaultExec(options) {
  if (typeof options.execFileSync === 'function') return false;
  return nodeExecFileSync.name !== 'execFileSync';
}

function formatEntry(entry, encoding) {
  if (encoding === null || encoding === 'buffer') {
    return Buffer.from(entry.buffer);
  }
  const enc = encoding || 'utf8';
  if (enc === 'utf8' || enc === 'utf-8') {
    if (entry.utf8 === null) {
      entry.utf8 = entry.buffer.toString('utf8');
    }
    return entry.utf8;
  }
  return entry.buffer.toString(enc);
}

function readDiskFile(filePath) {
  try {
    return fs.readFileSync(filePath);
  } catch (err) {
    if (err?.code === 'EGUARD') throw err;
    return null;
  }
}

function writeDiskFileAtomic(dirPath, fileName, buf) {
  let tmpPath = null;
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    const finalPath = path.join(dirPath, fileName);
    const suffix = `${process.pid}.${++tmpSeq}.${crypto.randomBytes(6).toString('hex')}`;
    tmpPath = path.join(dirPath, `.${fileName}.${suffix}.tmp`);
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, finalPath);
    tmpPath = null;
  } catch (err) {
    if (tmpPath) {
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
    }
    if (err?.code === 'EGUARD') throw err;
  }
}

function parseLsTreeNullDelimited(buf) {
  const map = new Map();
  const text = buf.toString('utf8');
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf('\0', start);
    const record = end === -1 ? text.slice(start) : text.slice(start, end);
    if (record) {
      const tab = record.indexOf('\t');
      if (tab > 0) {
        const meta = record.slice(0, tab);
        const rel = record.slice(tab + 1);
        const sp1 = meta.indexOf(' ');
        const sp2 = sp1 >= 0 ? meta.indexOf(' ', sp1 + 1) : -1;
        if (sp1 >= 0 && sp2 > sp1 && meta.slice(sp1 + 1, sp2) === 'blob') {
          map.set(rel, meta.slice(sp2 + 1));
        }
      }
    }
    if (end === -1) break;
    start = end + 1;
  }
  return map;
}

function loadCommitTreeMap(repoRoot, commit, cacheDir, allowGitLsTree, options) {
  const treeKey = getTreeCacheKey(repoRoot, commit);
  const mem = treeMemoryCache.get(treeKey);
  if (mem) return mem;

  const treesDir = path.join(cacheDir, 'trees');
  const diskBuf = readDiskFile(path.join(treesDir, treeKey));
  if (diskBuf !== null) {
    const parsed = parseLsTreeNullDelimited(diskBuf);
    treeMemoryCache.set(treeKey, parsed);
    return parsed;
  }

  if (!allowGitLsTree) return null;

  try {
    const execOpts = {
      cwd: repoRoot,
      maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore'],
    };
    if (options.timeout !== undefined) execOpts.timeout = options.timeout;
    if (options.env !== undefined) execOpts.env = options.env;
    const raw = nodeExecFileSync('git', ['ls-tree', '-r', '-z', commit], execOpts);
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
    const parsed = parseLsTreeNullDelimited(buf);
    treeMemoryCache.set(treeKey, parsed);
    writeDiskFileAtomic(treesDir, treeKey, buf);
    return parsed;
  } catch (err) {
    if (err?.code === 'EGUARD') throw err;
    return null;
  }
}

function runGitShow(execFn, spec, execCwd, options) {
  const execOpts = {
    cwd: execCwd,
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
    stdio: options.stdio ?? ['ignore', 'pipe', 'pipe'],
  };
  if (options.timeout !== undefined) execOpts.timeout = options.timeout;
  if (options.env !== undefined) execOpts.env = options.env;
  const raw = execFn('git', ['show', spec], execOpts);
  return Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
}

export function gitShowCached(commit, relPath, options = {}) {
  const hasInjectedExec = typeof options.execFileSync === 'function';
  const execFn = hasInjectedExec ? options.execFileSync : nodeExecFileSync;
  const cwdDir = toDirPath(options.cwd);
  const encoding = options.encoding === undefined ? 'utf8' : options.encoding;
  const repoRoot = options.repoRoot ? path.resolve(String(options.repoRoot)) : resolveGitRepoRoot(cwdDir);

  const canCache =
    Boolean(repoRoot) &&
    isPinnedCommitHash(commit) &&
    typeof relPath === 'string' &&
    relPath.length > 0 &&
    !isCacheDisabled(options) &&
    !isGuardedDefaultExec(options);

  if (!canCache) {
    const spec = relPath ? `${commit}:${relPath}` : String(commit);
    const buf = runGitShow(execFn, spec, cwdDir, options);
    return formatEntry({ buffer: buf, utf8: null }, encoding);
  }

  const canonicalRelPath = normalizeGitRelPath(repoRoot, cwdDir, relPath);
  const key = getGitShowCacheKey(repoRoot, commit, canonicalRelPath);
  const memHit = memoryCache.get(key);
  if (memHit) {
    return formatEntry(memHit, encoding);
  }

  const cacheDir = getGitShowCacheDir(options);
  const directDiskBuf = readDiskFile(path.join(cacheDir, key));
  if (directDiskBuf !== null) {
    const entry = { buffer: directDiskBuf, utf8: null };
    memoryCache.set(key, entry);
    return formatEntry(entry, encoding);
  }

  // Two-level commit tree -> blob SHA deduplication so identical files across commits share one blob entry.
  const treeMap = loadCommitTreeMap(repoRoot, commit, cacheDir, !hasInjectedExec, options);
  const blobSha = treeMap ? treeMap.get(canonicalRelPath) : null;
  if (blobSha) {
    const blobKey = getBlobCacheKey(repoRoot, blobSha);
    const blobMemHit = blobMemoryCache.get(blobKey);
    if (blobMemHit) {
      memoryCache.set(key, blobMemHit);
      return formatEntry(blobMemHit, encoding);
    }
    const blobsDir = path.join(cacheDir, 'blobs');
    const blobDiskBuf = readDiskFile(path.join(blobsDir, blobKey));
    if (blobDiskBuf !== null) {
      const entry = { buffer: blobDiskBuf, utf8: null };
      blobMemoryCache.set(blobKey, entry);
      memoryCache.set(key, entry);
      return formatEntry(entry, encoding);
    }

    const spec = `${commit}:${canonicalRelPath}`;
    const buf = runGitShow(execFn, spec, repoRoot, options);
    const entry = { buffer: buf, utf8: null };
    blobMemoryCache.set(blobKey, entry);
    memoryCache.set(key, entry);
    writeDiskFileAtomic(blobsDir, blobKey, buf);
    return formatEntry(entry, encoding);
  }

  const spec = `${commit}:${canonicalRelPath}`;
  const buf = runGitShow(execFn, spec, repoRoot, options);
  const entry = { buffer: buf, utf8: null };
  memoryCache.set(key, entry);
  writeDiskFileAtomic(cacheDir, key, buf);
  return formatEntry(entry, encoding);
}

export function gitShowBufferCached(commit, relPath, options = {}) {
  return gitShowCached(commit, relPath, { ...options, encoding: null });
}

export function gitShowSpecCached(spec, options = {}) {
  if (typeof spec !== 'string') {
    throw new TypeError('gitShowSpecCached requires a string spec');
  }
  const idx = spec.indexOf(':');
  if (idx <= 0) {
    return gitShowCached(spec, '', options);
  }
  return gitShowCached(spec.slice(0, idx), spec.slice(idx + 1), options);
}

export function execGitSyncCached(args, options = {}) {
  if (Array.isArray(args) && args.length === 2 && args[0] === 'show' && typeof args[1] === 'string') {
    const enc = options.encoding === undefined ? null : options.encoding;
    return gitShowSpecCached(args[1], { ...options, encoding: enc });
  }
  const execFn = typeof options.execFileSync === 'function' ? options.execFileSync : nodeExecFileSync;
  return execFn('git', args, options);
}
