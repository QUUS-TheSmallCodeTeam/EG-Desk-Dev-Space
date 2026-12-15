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
