import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Read-only permission checks shared by production storage and QA tooling.
// This module never changes an existing path or its permissions.
// chmod/uid do not describe Windows file ownership. Keep the same write
// boundary using the actual owner SID and DACL, including inherited rules.
export function isSafeWindowsAcl(acl, mask = 0o022) {
  if (!Number.isInteger(mask) || mask <= 0 || mask > 0o7777) return false;
  if (!acl || typeof acl !== 'object' || typeof acl.self !== 'string'
      || !/^S-\d-(?:\d+-)*\d+$/.test(acl.self) || acl.owner !== acl.self
      || !Array.isArray(acl.rules) || !acl.rules.length) return false;
  const allowed = new Set([acl.self, 'S-1-5-18', 'S-1-5-32-544']);
  // Include Windows generic and system-security ACCESS_MASK bits (GENERIC_READ/WRITE/EXECUTE/ALL,
  // MAXIMUM_ALLOWED, ACCESS_SYSTEM_SECURITY) so non-expanded ACEs cannot bypass the mask.
  const forbidden = ((mask & 0o044) ? 0xf31f01ff : (0x530d0156 | ((mask & 0o011) ? 0x20000020 : 0))) >>> 0;
  for (let i = 0; i < acl.rules.length; i++) {
    if (!Object.hasOwn(acl.rules, i)) return false;
    const rule = acl.rules[i];
    if (!rule || typeof rule !== 'object' || typeof rule.sid !== 'string' || !rule.sid
        || !Number.isSafeInteger(rule.rights) || rule.rights < -0x80000000 || rule.rights > 0xffffffff
        || typeof rule.allow !== 'boolean') return false;
    if (rule.allow && !allowed.has(rule.sid) && (((rule.rights >>> 0) & forbidden) !== 0)) return false;
  }
  return true;
}

function windowsAcl(target) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Paths cross the process boundary as data, never interpolated shell code.
  const script = `$ErrorActionPreference='Stop';
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);
$target=$env:EGDESK_QA_ACL_TARGET;
$self=[Security.Principal.WindowsIdentity]::GetCurrent().User;
$item=Get-Item -LiteralPath $target -Force;
if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {throw 'Reparse target refused'};
$acl=Get-Acl -LiteralPath $target;
[pscustomobject]@{self=$self.Value;owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$acl.AreAccessRulesProtected;rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|ForEach-Object{[pscustomobject]@{sid=$_.IdentityReference.Value;rights=[int64]$_.FileSystemRights;allow=($_.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow)}})}|ConvertTo-Json -Depth 4 -Compress`;
  return JSON.parse(execFileSync(powershell,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
      // A PowerShell 7 parent may otherwise make Windows PowerShell load
      // incompatible versions of its built-in security module.
      env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'),
        EGDESK_QA_ACL_TARGET: target },
    }));
}

export function isOwnedAndPrivate(target, info, mask = 0o022) {
  if (typeof target !== 'string' || !target || target.includes('\0')
      || !path.isAbsolute(target) || (target.length > 1 && /[\\/]$/.test(target))) return false;
  if (!Number.isInteger(mask) || mask <= 0 || mask > 0o7777) return false;
  try {
    const diskInfo = fs.lstatSync(target);
    if (diskInfo.isSymbolicLink() || !(diskInfo.isFile() || diskInfo.isDirectory())) return false;
    if (diskInfo.isFile() && diskInfo.nlink !== 1) return false;
    const given = info === undefined ? diskInfo : info;
    if (!given || typeof given !== 'object' || typeof given.isSymbolicLink !== 'function'
        || given.isSymbolicLink()) return false;
    if (typeof given.isFile === 'function' && typeof given.isDirectory === 'function'
        && !(given.isFile() || given.isDirectory())) return false;
    if (typeof given.isFile === 'function' && given.isFile()
        && given.nlink !== undefined && Number(given.nlink) !== 1) return false;
    if (given.dev !== undefined && given.ino !== undefined
        && (BigInt(given.dev) !== BigInt(diskInfo.dev) || BigInt(given.ino) !== BigInt(diskInfo.ino))) return false;
    if (fs.realpathSync.native(target) !== target) return false;
    if (process.platform !== 'win32') {
      const uid = process.getuid();
      if (!Number.isInteger(given.uid) || !Number.isInteger(given.mode)) return false;
      const givenType = given.mode & fs.constants.S_IFMT;
      if (givenType !== 0 && givenType !== fs.constants.S_IFREG && givenType !== fs.constants.S_IFDIR) return false;
      return given.uid === uid && diskInfo.uid === uid
        && (given.mode & mask) === 0 && (diskInfo.mode & mask) === 0;
    }
    return isSafeWindowsAcl(windowsAcl(target), mask);
  } catch {
    return false;
  }
}

// Verify a SQLite database or sidecar (-wal/-shm/-journal) is a private,
// unlinked regular file (or absent). For ephemeral sidecars, tolerate concurrent
// peers unlinking (nlink === 0 on APFS) or recreating the file between lstatSync
// and isOwnedAndPrivate while still failing closed immediately on symlinks,
// hardlinks (nlink > 1), non-files, wrong owners, or loose permissions.
export function isPrivateSqliteFile(target, { ephemeral = false } = {}) {
  const maxAttempts = ephemeral ? 8 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let info;
    try {
      info = fs.lstatSync(target);
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      throw error;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1) return false;
    if (info.nlink === 0) {
      if (!ephemeral) return false;
      continue;
    }
    if (isOwnedAndPrivate(target, info, 0o077)) return true;
    if (!ephemeral) return false;
    if (process.platform !== 'win32'
        && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) {
      return false;
    }
  }
  return false;
}

const DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc']);

function isAllowedDarwinSystemSymlinkSync(cur, st) {
  if (process.platform !== 'darwin' || !DARWIN_SYSTEM_SYMLINKS.has(cur) || st.uid !== 0) return false;
  try { return fs.realpathSync.native(cur) === `/private${cur}`; } catch { return false; }
}

async function isAllowedDarwinSystemSymlinkAsync(cur, st) {
  if (process.platform !== 'darwin' || !DARWIN_SYSTEM_SYMLINKS.has(cur) || st.uid !== 0) return false;
  try { return (await fs.promises.realpath(cur)) === `/private${cur}`; } catch { return false; }
}

// Walk every path segment from root to `dirPath` and return true if any
// existing ancestor (or the target itself) is a symlink or non-directory.
// Permits only macOS root-owned /tmp, /var, /etc -> /private/* aliases.
export function hasSymlinkAncestorSync(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) return true;
  const pathImpl = /^[A-Za-z]:[\\/]/.test(dirPath) ? path.win32 : path.posix;
  const cleanDir = pathImpl.resolve(dirPath);
  const root = pathImpl.parse(cleanDir).root;
  const rel = cleanDir.slice(root.length);
  if (!rel) return false;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = pathImpl.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur); } catch (err) {
      if (err?.code === 'ENOENT') break;
      return true;
    }
    if (st.isSymbolicLink()) {
      if (isAllowedDarwinSystemSymlinkSync(cur, st)) continue;
      return true;
    }
    if (!st.isDirectory()) return true;
  }
  return false;
}

export async function hasSymlinkAncestor(dirPath) {
  if (typeof dirPath !== 'string' || !dirPath || dirPath.includes('\0') || !path.isAbsolute(dirPath)) return true;
  const pathImpl = /^[A-Za-z]:[\\/]/.test(dirPath) ? path.win32 : path.posix;
  const cleanDir = pathImpl.resolve(dirPath);
  const root = pathImpl.parse(cleanDir).root;
  const rel = cleanDir.slice(root.length);
  if (!rel) return false;
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = pathImpl.join(cur, part);
    let st;
    try { st = await fs.promises.lstat(cur); } catch (err) {
      if (err?.code === 'ENOENT') break;
      return true;
    }
    if (st.isSymbolicLink()) {
      if (await isAllowedDarwinSystemSymlinkAsync(cur, st)) continue;
      return true;
    }
    if (!st.isDirectory()) return true;
  }
  return false;
}

const LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4));

function isLockHolderDead(lockPath, staleMs) {
  let st;
  try { st = fs.lstatSync(lockPath, { bigint: true }); } catch { return { dead: false, st: null }; }
  if (!st.isFile() || st.isSymbolicLink()) return { dead: false, st: null };
  const ageMs = Date.now() - Number(st.mtimeMs);
  if (ageMs >= staleMs) return { dead: true, st };
  try {
    const fd = fs.openSync(lockPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let raw = '';
    try { raw = fs.readFileSync(fd, 'utf8'); } finally { fs.closeSync(fd); }
    const parsed = JSON.parse(raw);
    const pid = parsed?.pid;
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        return { dead: false, st };
      } catch (err) {
        if (err?.code === 'ESRCH') return { dead: true, st };
      }
    }
  } catch {
    // Lock file may still be mid-write by holder; treat as live unless aged out.
  }
  return { dead: false, st };
}

// Cross-process advisory lockfile using atomic O_CREAT|O_EXCL|O_NOFOLLOW (0600).
// Safely reaps locks left by SIGKILLed peers (ESRCH) or older than staleMs.
export function withPrivateFileLockSync(lockPath, fn, { maxWaitMs = 5000, staleMs = 15000 } = {}) {
  const deadline = Date.now() + maxWaitMs;
  let heldStat = null;
  let attempt = 0;
  for (;;) {
    let fd = null;
    try {
      fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600);
      heldStat = fs.fstatSync(fd, { bigint: true });
      const payload = Buffer.from(JSON.stringify({ pid: process.pid, at: Date.now() }) + '\n', 'utf8');
      fs.writeSync(fd, payload, 0, payload.length);
      fs.closeSync(fd);
      fd = null;
      break;
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch {} }
      if (err?.code !== 'EEXIST') throw err;
      const { dead, st } = isLockHolderDead(lockPath, staleMs);
      if (dead && st) {
        try {
          const cur = fs.lstatSync(lockPath, { bigint: true });
          if (cur.dev === st.dev && cur.ino === st.ino && !cur.isSymbolicLink() && cur.isFile()) {
            fs.unlinkSync(lockPath);
            continue;
          }
        } catch {}
      }
      if (Date.now() >= deadline) {
        throw Object.assign(new Error(`Timed out waiting for private file lock`), { code: 'LOCK_TIMEOUT' });
      }
      const delay = Math.min(40, 4 + attempt * 2) + Math.floor(Math.random() * 6);
      attempt += 1;
      Atomics.wait(LOCK_WAIT_BUF, 0, 0, delay);
    }
  }
  try {
    return fn();
  } finally {
    if (heldStat) {
      try {
        const cur = fs.lstatSync(lockPath, { bigint: true });
        if (cur.dev === heldStat.dev && cur.ino === heldStat.ino && !cur.isSymbolicLink() && cur.isFile()) {
          fs.unlinkSync(lockPath);
        }
      } catch {}
    }
  }
}
