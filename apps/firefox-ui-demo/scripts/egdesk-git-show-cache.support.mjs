// Zero-disk in-process memory cache + persistent `git cat-file --batch` worker for immutable
// `git show <hash>:<path>` reads in tests.
// Only fixed commit hashes ([0-9a-f]{7,40}) are cached/batched; mutable refs (HEAD, branches,
// tags, worktree) bypass both cache and batch worker.
// Preserves 100% byte identity, EGDESK_GIT_SHOW_CACHE=0 kill-switch, and EGUARD (guard.mjs) propagation.

import { execFileSync as nodeExecFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

const PINNED_COMMIT_RE = /^[0-9a-f]{7,40}$/;
const DEFAULT_MAX_BUFFER = 1 << 28;
const DEFAULT_WAIT_TIMEOUT_MS = 30_000;
const MAX_CHUNK_CAP = 16 * 1024 * 1024;
const MAX_MEMORY_CACHE_ENTRIES = 256;
const MAX_MEMORY_CACHE_BYTES = 128 * 1024 * 1024;
const MAX_BLOB_CACHE_ENTRIES = 256;
const MAX_BLOB_CACHE_BYTES = 128 * 1024 * 1024;
const MAX_REPO_ROOT_CACHE_ENTRIES = 256;
const MAX_BATCH_CLIENTS = 8;
const DANGEROUS_GIT_GLOBAL_FLAGS = new Set([
  '-c',
  '--config-env',
  '--exec-path',
  '--upload-pack',
  '--receive-pack',
]);

// SharedArrayBuffer layout:
//   [0..63]   Int32Array control slots (16 x int32)
//   [64..127] ASCII object SHA bytes (40..64 bytes)
//   [128..]   Payload / request data buffer (CHUNK_CAP bytes)
const CTRL_INT32_COUNT = 16;
const SHA_OFFSET = 64;
const SHA_CAP = 64;
const DATA_OFFSET = 128;
const DEFAULT_CHUNK_CAP = 4 * 1024 * 1024; // 4 MiB (fits 2.8MB surface JS in 1 round-trip)

const CTRL_STATE = 0;
const CTRL_REQ_LEN = 1;
const CTRL_RESP_STATUS = 2;
const CTRL_TOTAL_LEN = 3;
const CTRL_CHUNK_LEN = 4;
const CTRL_SHA_LEN = 5;

const STATE_IDLE = 0;
const STATE_REQ_READY = 1;
const STATE_RESP_CHUNK = 2;
const STATE_CHUNK_ACK = 3;
const STATE_RESP_DONE = 4;
const STATE_SHUTDOWN = 5;

const RESP_OK_BLOB = 0;
const RESP_MISSING = 1;
const RESP_NOT_BLOB = 2;
const RESP_ERROR = 3;

// ---- Worker thread implementation (runs when spawned via new Worker(new URL(import.meta.url))) ----
if (!isMainThread && workerData && workerData.__egdeskGitBatchWorker === true) {
  runBatchWorker(workerData).catch(() => {
    try {
      const ctrl = new Int32Array(workerData.sab, 0, CTRL_INT32_COUNT);
      Atomics.store(ctrl, CTRL_RESP_STATUS, RESP_ERROR);
      Atomics.store(ctrl, CTRL_TOTAL_LEN, 0);
      Atomics.store(ctrl, CTRL_CHUNK_LEN, 0);
      Atomics.store(ctrl, CTRL_SHA_LEN, 0);
      Atomics.store(ctrl, CTRL_STATE, STATE_RESP_DONE);
      Atomics.notify(ctrl, CTRL_STATE, 1);
    } catch {}
    process.exit(1);
  });
}

function createByteReader(stream) {
  const chunks = [];
  let totalBuffered = 0;
  let headOffset = 0;
  let ended = false;
  let streamError = null;
  let waiter = null;

  const wake = () => {
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn();
    }
  };

  stream.on('data', (chunk) => {
    if (chunk.length > 0) {
      chunks.push(chunk);
      totalBuffered += chunk.length;
      wake();
    }
  });
  stream.on('end', () => {
    ended = true;
    wake();
  });
  stream.on('close', () => {
    ended = true;
    wake();
  });
  stream.on('error', (err) => {
    streamError = err;
    ended = true;
    wake();
  });

  async function waitForData() {
    if (totalBuffered > 0) return true;
    if (ended) return false;
    await new Promise((resolve) => {
      waiter = resolve;
    });
    return totalBuffered > 0;
  }

  function consumeBytes(n, dest = null, destOffset = 0) {
    let remaining = n;
    let outPos = destOffset;
    while (remaining > 0) {
      const head = chunks[0];
      const avail = head.length - headOffset;
      const take = remaining < avail ? remaining : avail;
      if (dest) {
        head.copy(dest, outPos, headOffset, headOffset + take);
        outPos += take;
      }
      headOffset += take;
      totalBuffered -= take;
      remaining -= take;
      if (headOffset === head.length) {
        chunks.shift();
        headOffset = 0;
      }
    }
  }

  async function readLineUtf8() {
    const parts = [];
    while (true) {
      while (totalBuffered === 0) {
        if (!(await waitForData())) {
          if (streamError) throw streamError;
          return null;
        }
      }
      const head = chunks[0];
      const nlIdx = head.indexOf(0x0a, headOffset);
      if (nlIdx !== -1) {
        const len = nlIdx - headOffset;
        if (len > 0) {
          parts.push(head.subarray(headOffset, nlIdx));
        }
        consumeBytes(len + 1);
        return parts.length === 0 ? '' : Buffer.concat(parts).toString('utf8');
      }
      const avail = head.length - headOffset;
      parts.push(Buffer.from(head.subarray(headOffset)));
      consumeBytes(avail);
    }
  }

  async function readExactInto(dest, len) {
    let filled = 0;
    while (filled < len) {
      while (totalBuffered === 0) {
        if (!(await waitForData())) {
          throw streamError || new Error('unexpected EOF from git cat-file --batch');
        }
      }
      const take = Math.min(len - filled, totalBuffered);
      consumeBytes(take, dest, filled);
      filled += take;
    }
  }

  async function discardExact(len) {
    let remaining = len;
    while (remaining > 0) {
      while (totalBuffered === 0) {
        if (!(await waitForData())) {
          throw streamError || new Error('unexpected EOF from git cat-file --batch');
        }
      }
      const take = Math.min(remaining, totalBuffered);
      consumeBytes(take);
      remaining -= take;
    }
  }

  async function readSingleByte() {
    while (totalBuffered === 0) {
      if (!(await waitForData())) {
        throw streamError || new Error('unexpected EOF waiting for trailing newline');
      }
    }
    const b = chunks[0][headOffset];
    consumeBytes(1);
    return b;
  }

  return { readLineUtf8, readExactInto, discardExact, readSingleByte };
}

async function waitWhileStateIn(ctrl, states) {
  while (true) {
    const cur = Atomics.load(ctrl, CTRL_STATE);
    if (!states.includes(cur)) return cur;
    const res = Atomics.waitAsync(ctrl, CTRL_STATE, cur);
    if (res.async) await res.value;
  }
}

async function runBatchWorker({ sab, repoRoot, chunkCap }) {
  const ctrl = new Int32Array(sab, 0, CTRL_INT32_COUNT);
  const shaView = new Uint8Array(sab, SHA_OFFSET, SHA_CAP);
  const dataView = new Uint8Array(sab, DATA_OFFSET, chunkCap);
  const dataBuf = Buffer.from(sab, DATA_OFFSET, chunkCap);

  const child = spawn('git', ['cat-file', '--batch'], {
    cwd: repoRoot,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let childDead = false;
  child.on('error', () => { childDead = true; });
  child.on('exit', () => { childDead = true; });
  child.stdin.on('error', () => { childDead = true; });

  const reader = createByteReader(child.stdout);

  const finishResponse = (status, totalLen = 0, chunkLen = 0, shaLen = 0) => {
    Atomics.store(ctrl, CTRL_RESP_STATUS, status);
    Atomics.store(ctrl, CTRL_TOTAL_LEN, totalLen);
    Atomics.store(ctrl, CTRL_CHUNK_LEN, chunkLen);
    Atomics.store(ctrl, CTRL_SHA_LEN, shaLen);
    Atomics.store(ctrl, CTRL_STATE, STATE_RESP_DONE);
    Atomics.notify(ctrl, CTRL_STATE, 1);
  };

  try {
    while (true) {
      const state = await waitWhileStateIn(ctrl, [STATE_IDLE, STATE_RESP_DONE]);
      if (state === STATE_SHUTDOWN) break;
      if (state !== STATE_REQ_READY) continue;

      if (childDead) {
        finishResponse(RESP_ERROR);
        break;
      }

      const reqLen = Atomics.load(ctrl, CTRL_REQ_LEN);
      const spec = Buffer.from(dataView.subarray(0, reqLen)).toString('utf8');

      try {
        child.stdin.write(`${spec}\n`);
        const header = await reader.readLineUtf8();
        if (header === null) {
          finishResponse(RESP_ERROR);
          break;
        }

        if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
          finishResponse(RESP_MISSING);
          continue;
        }

        const sp1 = header.indexOf(' ');
        const sp2 = sp1 >= 0 ? header.indexOf(' ', sp1 + 1) : -1;
        if (sp1 <= 0 || sp2 <= sp1) {
          finishResponse(RESP_ERROR);
          break;
        }

        const sha = header.slice(0, sp1);
        const objType = header.slice(sp1 + 1, sp2);
        const size = Number(header.slice(sp2 + 1));
        if (!/^[0-9a-f]{40,64}$/.test(sha) || !Number.isInteger(size) || size < 0) {
          finishResponse(RESP_ERROR);
          break;
        }

        if (objType !== 'blob') {
          await reader.discardExact(size + 1);
          finishResponse(RESP_NOT_BLOB);
          continue;
        }

        const shaBytes = Buffer.from(sha, 'ascii');
        shaView.set(shaBytes, 0);

        if (size <= chunkCap) {
          if (size > 0) {
            await reader.readExactInto(dataBuf, size);
          }
          const trailing = await reader.readSingleByte();
          if (trailing !== 0x0a) {
            finishResponse(RESP_ERROR);
            break;
          }
          finishResponse(RESP_OK_BLOB, size, size, shaBytes.length);
        } else {
          let remaining = size;
          let aborted = false;
          while (remaining > chunkCap) {
            await reader.readExactInto(dataBuf, chunkCap);
            remaining -= chunkCap;
            Atomics.store(ctrl, CTRL_RESP_STATUS, RESP_OK_BLOB);
            Atomics.store(ctrl, CTRL_TOTAL_LEN, size);
            Atomics.store(ctrl, CTRL_CHUNK_LEN, chunkCap);
            Atomics.store(ctrl, CTRL_SHA_LEN, shaBytes.length);
            Atomics.store(ctrl, CTRL_STATE, STATE_RESP_CHUNK);
            Atomics.notify(ctrl, CTRL_STATE, 1);

            const nextState = await waitWhileStateIn(ctrl, [STATE_RESP_CHUNK]);
            if (nextState === STATE_SHUTDOWN) {
              aborted = true;
              break;
            }
          }
          if (aborted) break;

          if (remaining > 0) {
            await reader.readExactInto(dataBuf, remaining);
          }
          const trailing = await reader.readSingleByte();
          if (trailing !== 0x0a) {
            finishResponse(RESP_ERROR);
            break;
          }
          finishResponse(RESP_OK_BLOB, size, remaining, shaBytes.length);
        }
      } catch {
        finishResponse(RESP_ERROR);
        break;
      }
    }
  } finally {
    try { child.stdin.end(); } catch {}
    try { if (!childDead) child.kill(); } catch {}
  }
}

// ---- Main thread cache + worker pool ----
const memoryCache = new Map();
const blobMemoryCache = new Map();
const repoRootCache = new Map();
const batchClients = new Map();
let memoryCacheBytes = 0;
let blobMemoryCacheBytes = 0;
let exitHookRegistered = false;

function setBoundedCache(map, key, entry, maxEntries, maxBytes, getBytes, setBytes) {
  const existing = map.get(key);
  if (existing) {
    setBytes(getBytes() - existing.buffer.length);
    map.delete(key);
  }
  const entryBytes = entry.buffer.length;
  if (entryBytes > maxBytes) return;
  while (map.size >= maxEntries || (map.size > 0 && getBytes() + entryBytes > maxBytes)) {
    const oldestKey = map.keys().next().value;
    const oldest = map.get(oldestKey);
    map.delete(oldestKey);
    if (oldest) setBytes(getBytes() - oldest.buffer.length);
  }
  map.set(key, entry);
  setBytes(getBytes() + entryBytes);
}

function getLruEntry(map, key) {
  const value = map.get(key);
  if (value === undefined) return undefined;
  map.delete(key);
  map.set(key, value);
  return value;
}

function registerExitCleanup() {
  if (exitHookRegistered || !isMainThread) return;
  exitHookRegistered = true;
  process.once('beforeExit', () => {
    closeGitShowBatchWorkers();
  });
  process.once('exit', () => {
    closeGitShowBatchWorkers();
  });
}

function createBatchClient(repoRoot, chunkCap = DEFAULT_CHUNK_CAP) {
  registerExitCleanup();
  const sab = new SharedArrayBuffer(DATA_OFFSET + chunkCap);
  const ctrl = new Int32Array(sab, 0, CTRL_INT32_COUNT);
  const shaView = new Uint8Array(sab, SHA_OFFSET, SHA_CAP);
  const dataView = new Uint8Array(sab, DATA_OFFSET, chunkCap);
  Atomics.store(ctrl, CTRL_STATE, STATE_IDLE);

  const worker = new Worker(new URL(import.meta.url), {
    execArgv: [],
    workerData: {
      __egdeskGitBatchWorker: true,
      sab,
      repoRoot,
      chunkCap,
    },
  });
  worker.unref();

  let closed = false;
  worker.on('error', () => { closed = true; });
  worker.on('exit', () => { closed = true; });

  function close(forceTerminate = false) {
    if (closed) return;
    closed = true;
    try {
      Atomics.store(ctrl, CTRL_STATE, STATE_SHUTDOWN);
      Atomics.notify(ctrl, CTRL_STATE, 1);
    } catch {}
    if (forceTerminate) {
      try {
        worker.terminate();
      } catch {}
    }
  }

  function query(spec, timeoutMs, maxBuffer) {
    if (closed) return { status: RESP_ERROR, sha: null, buffer: null };
    const specBytes = Buffer.from(spec, 'utf8');
    if (specBytes.length > chunkCap) {
      return { status: RESP_ERROR, sha: null, buffer: null };
    }

    dataView.set(specBytes, 0);
    Atomics.store(ctrl, CTRL_REQ_LEN, specBytes.length);
    Atomics.store(ctrl, CTRL_STATE, STATE_REQ_READY);
    Atomics.notify(ctrl, CTRL_STATE, 1);

    let outBuf = null;
    let outOffset = 0;

    while (true) {
      let cur = Atomics.load(ctrl, CTRL_STATE);
      while (cur === STATE_REQ_READY || cur === STATE_CHUNK_ACK) {
        const waited = Atomics.wait(ctrl, CTRL_STATE, cur, timeoutMs);
        if (waited === 'timed-out') {
          close(true);
          return { status: RESP_ERROR, sha: null, buffer: null };
        }
        cur = Atomics.load(ctrl, CTRL_STATE);
      }

      const status = Atomics.load(ctrl, CTRL_RESP_STATUS);
      const totalLen = Atomics.load(ctrl, CTRL_TOTAL_LEN);
      const chunkLen = Atomics.load(ctrl, CTRL_CHUNK_LEN);
      const shaLen = Atomics.load(ctrl, CTRL_SHA_LEN);

      if (cur === STATE_RESP_CHUNK) {
        if (totalLen < 0 || chunkLen < 0 || chunkLen > chunkCap || totalLen > maxBuffer || outOffset + chunkLen > totalLen) {
          close();
          return { status: RESP_ERROR, sha: null, buffer: null };
        }
        if (outBuf === null) {
          outBuf = Buffer.allocUnsafe(totalLen);
        }
        outBuf.set(dataView.subarray(0, chunkLen), outOffset);
        outOffset += chunkLen;
        Atomics.store(ctrl, CTRL_STATE, STATE_CHUNK_ACK);
        Atomics.notify(ctrl, CTRL_STATE, 1);
        continue;
      }

      if (cur === STATE_RESP_DONE) {
        let sha = null;
        if (status === RESP_OK_BLOB) {
          if (
            totalLen < 0 ||
            chunkLen < 0 ||
            chunkLen > chunkCap ||
            shaLen < 0 ||
            shaLen > SHA_CAP ||
            totalLen > maxBuffer ||
            outOffset + chunkLen > totalLen
          ) {
            Atomics.store(ctrl, CTRL_STATE, STATE_IDLE);
            return { status: RESP_ERROR, sha: null, buffer: null };
          }
          sha = Buffer.from(shaView.subarray(0, shaLen)).toString('ascii');
          if (outBuf === null) {
            outBuf = Buffer.allocUnsafe(totalLen);
          }
          if (chunkLen > 0) {
            outBuf.set(dataView.subarray(0, chunkLen), outOffset);
            outOffset += chunkLen;
          }
        }
        Atomics.store(ctrl, CTRL_STATE, STATE_IDLE);
        return { status, sha, buffer: outBuf };
      }

      close();
      return { status: RESP_ERROR, sha: null, buffer: null };
    }
  }

  return { query, close, isClosed: () => closed };
}

function getBatchClient(repoRoot, chunkCap = DEFAULT_CHUNK_CAP) {
  const poolKey = `${repoRoot}\0${chunkCap}`;
  let client = batchClients.get(poolKey);
  if (client && !client.isClosed()) {
    batchClients.delete(poolKey);
    batchClients.set(poolKey, client);
    return client;
  }
  if (client) {
    client.close();
    batchClients.delete(poolKey);
  }
  while (batchClients.size >= MAX_BATCH_CLIENTS) {
    const oldestKey = batchClients.keys().next().value;
    const oldest = batchClients.get(oldestKey);
    batchClients.delete(oldestKey);
    oldest?.close();
  }
  client = createBatchClient(repoRoot, chunkCap);
  batchClients.set(poolKey, client);
  return client;
}

export function closeGitShowBatchWorkers() {
  for (const client of batchClients.values()) {
    client.close();
  }
  batchClients.clear();
}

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
      if (repoRootCache.size >= MAX_REPO_ROOT_CACHE_ENTRIES) {
        repoRootCache.delete(repoRootCache.keys().next().value);
      }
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
    if (rel && rel !== '..' && !rel.startsWith('../') && !path.isAbsolute(rel)) {
      return rel;
    }
    return rel;
  }
  if (!slashed.startsWith('/') && !slashed.startsWith('./') && !slashed.startsWith('../')) {
    return path.posix.normalize(slashed);
  }
  return slashed;
}

function assertSafeGitShowSpec(commit, relPath, canonicalRelPath) {
  if (typeof commit !== 'string' || commit.length === 0 || commit.startsWith('-') || /[\0\r\n]/.test(commit)) {
    throw new RangeError('Unsafe git show commit or spec');
  }
  if (relPath !== undefined && relPath !== '') {
    if (typeof relPath !== 'string' || /[\0\r\n]/.test(relPath)) {
      throw new RangeError('Unsafe git show path');
    }
    if (
      !canonicalRelPath ||
      canonicalRelPath.startsWith('/') ||
      canonicalRelPath === '..' ||
      canonicalRelPath.startsWith('../') ||
      /[\0\r\n]/.test(canonicalRelPath)
    ) {
      throw new RangeError('Git show path escapes repository root');
    }
  }
}

function assertSafeGitArgs(args) {
  if (!Array.isArray(args) || args.length === 0) {
    throw new TypeError('execGitSyncCached requires a non-empty string args array');
  }
  let subcommand = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (typeof arg !== 'string' || arg.includes('\0')) {
      throw new TypeError('Git arguments must be strings without NUL bytes');
    }
    if (subcommand === null) {
      if (arg.startsWith('-')) {
        const flagName = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
        if (DANGEROUS_GIT_GLOBAL_FLAGS.has(flagName)) {
          throw new RangeError(`Unsafe git option rejected: ${flagName}`);
        }
        continue;
      }
      subcommand = arg;
    } else if (subcommand === 'show') {
      if (arg === '--output' || arg.startsWith('--output=')) {
        throw new RangeError('Unsafe git show option rejected: --output');
      }
    }
  }
}

export function getGitShowCacheKey(repoRoot, commit, relPath) {
  return crypto
    .createHash('sha256')
    .update(`${repoRoot}\0${commit}:${relPath}`)
    .digest('hex');
}

export function clearGitShowMemoryCache() {
  memoryCache.clear();
  blobMemoryCache.clear();
  repoRootCache.clear();
  memoryCacheBytes = 0;
  blobMemoryCacheBytes = 0;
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
  const opts = options && typeof options === 'object' ? options : {};
  const hasInjectedExec = typeof opts.execFileSync === 'function';
  const execFn = hasInjectedExec ? opts.execFileSync : nodeExecFileSync;
  const cwdDir = toDirPath(opts.cwd);
  const encoding = opts.encoding === undefined ? 'utf8' : opts.encoding;
  const repoRoot = opts.repoRoot ? path.resolve(String(opts.repoRoot)) : resolveGitRepoRoot(cwdDir);
  const maxBuffer = Number.isSafeInteger(opts.maxBuffer) && opts.maxBuffer >= 0
    ? opts.maxBuffer
    : DEFAULT_MAX_BUFFER;
  const timeoutMs = Number.isFinite(opts.timeout) && opts.timeout > 0
    ? opts.timeout
    : DEFAULT_WAIT_TIMEOUT_MS;

  const hasRelPath = typeof relPath === 'string' && relPath.length > 0;
  const canonicalRelPath = hasRelPath ? normalizeGitRelPath(repoRoot, cwdDir, relPath) : '';
  assertSafeGitShowSpec(commit, hasRelPath ? relPath : '', canonicalRelPath);

  const canCache =
    Boolean(repoRoot) &&
    isPinnedCommitHash(commit) &&
    hasRelPath &&
    opts.env === undefined &&
    !isCacheDisabled(opts) &&
    !isGuardedDefaultExec(opts);

  if (!canCache) {
    const spec = hasRelPath ? `${commit}:${relPath}` : String(commit);
    const buf = runGitShow(execFn, spec, cwdDir, { ...opts, maxBuffer });
    return formatEntry({ buffer: buf, utf8: null }, encoding);
  }

  const key = getGitShowCacheKey(repoRoot, commit, canonicalRelPath);
  const memHit = getLruEntry(memoryCache, key);
  if (memHit && memHit.buffer.length <= maxBuffer) {
    return formatEntry(memHit, encoding);
  }

  const spec = `${commit}:${canonicalRelPath}`;
  const canUseBatch =
    isMainThread &&
    !hasInjectedExec &&
    opts.env === undefined &&
    !/[\r\n\0]/.test(spec);

  if (canUseBatch) {
    const chunkCap =
      Number.isInteger(opts.chunkCap) && opts.chunkCap >= 256
        ? Math.min(MAX_CHUNK_CAP, opts.chunkCap)
        : DEFAULT_CHUNK_CAP;
    const poolKey = `${repoRoot}\0${chunkCap}`;
    const client = getBatchClient(repoRoot, chunkCap);
    const res = client.query(spec, timeoutMs, maxBuffer);

    if (res.status === RESP_OK_BLOB && res.buffer !== null) {
      let entry = null;
      if (res.sha) {
        const blobKey = `${repoRoot}\0${res.sha}`;
        entry = getLruEntry(blobMemoryCache, blobKey) || null;
        if (!entry) {
          entry = { buffer: res.buffer, utf8: null };
          setBoundedCache(
            blobMemoryCache,
            blobKey,
            entry,
            MAX_BLOB_CACHE_ENTRIES,
            MAX_BLOB_CACHE_BYTES,
            () => blobMemoryCacheBytes,
            (v) => { blobMemoryCacheBytes = v; },
          );
        }
      } else {
        entry = { buffer: res.buffer, utf8: null };
      }
      setBoundedCache(
        memoryCache,
        key,
        entry,
        MAX_MEMORY_CACHE_ENTRIES,
        MAX_MEMORY_CACHE_BYTES,
        () => memoryCacheBytes,
        (v) => { memoryCacheBytes = v; },
      );
      return formatEntry(entry, encoding);
    }

    if (res.status === RESP_ERROR) {
      client.close();
      batchClients.delete(poolKey);
    }
    // Missing path, non-blob object, or batch error: fall back to direct `git show`
    // so error semantics and non-blob output stay 100% identical (failures are never cached).
  }

  const buf = runGitShow(execFn, spec, repoRoot, { ...opts, maxBuffer });
  const entry = { buffer: buf, utf8: null };
  setBoundedCache(
    memoryCache,
    key,
    entry,
    MAX_MEMORY_CACHE_ENTRIES,
    MAX_MEMORY_CACHE_BYTES,
    () => memoryCacheBytes,
    (v) => { memoryCacheBytes = v; },
  );
  return formatEntry(entry, encoding);
}

export function gitShowBufferCached(commit, relPath, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  return gitShowCached(commit, relPath, { ...opts, encoding: null });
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
  assertSafeGitArgs(args);
  const opts = options && typeof options === 'object' ? options : {};
  if (args.length === 2 && args[0] === 'show') {
    const enc = opts.encoding === undefined ? null : opts.encoding;
    return gitShowSpecCached(args[1], { ...opts, encoding: enc });
  }
  const execFn = typeof opts.execFileSync === 'function' ? opts.execFileSync : nodeExecFileSync;
  return execFn('git', args, opts);
}
