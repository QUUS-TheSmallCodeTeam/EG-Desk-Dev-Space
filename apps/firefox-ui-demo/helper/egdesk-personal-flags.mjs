// Personal developer flags (owner request 2026-11-26: "항상 킴으로 마치 내 개인 설정 하듯"). The person's own choice of EG-Desk feature flags is kept
// in their EG-Desk data folder (<data>/settings/egdesk-personal-flags.json) and applied when the bridge starts, like a personal setting:
// - only names EGDESK_[A-Z0-9_] with a short word value (on, off, files, advisory, none, waiting ..., or a model id like gpt-6.2-astra) are read; paths and anything else are ignored,
// - a flag set explicitly in the environment wins (the launch command can still override the file),
// - a missing, unreadable or broken file changes nothing (no file = no effect, the default).
// It runs before applyUpperBundle so EGDESK_UPPER from the file switches the bundle the same way an explicit value does.
// File shape: { "flags": { "EGDESK_UPPER": "on", ... } } (a bare object of flags is accepted too).
import fs from 'node:fs'
import path from 'node:path'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'

export const PERSONAL_FLAGS_FILE = 'egdesk-personal-flags.json'
const MAX_PERSONAL_FLAGS_BYTES = 64 * 1024
const NAME = /^EGDESK_[A-Z0-9_]{1,64}$/
// Round p (Main, owner request 12-02 "이지데스크 안에 채팅도 코덱스 6.2 아스트라로"): a model id such as gpt-6.2-astra has dots, so a dot is allowed inside a value
// (never first, never two in a row; still no slash, space or anything path-like). EGDESK_CODEX_MODEL is then checked again by the launch builder.
const VALUE = /^(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9_.-]{0,31}$/

function readSafeFlagsFile(file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || /[\\/]$/.test(file)) return null
  let fd
  try {
    const cleanFile = path.resolve(file)
    const parentDir = path.dirname(cleanFile)
    if (hasSymlinkAncestorSync(parentDir)) return null
    const parentStat = fs.lstatSync(parentDir)
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) return null
    const lstat = fs.lstatSync(cleanFile)
    if (lstat.isSymbolicLink() || !lstat.isFile() || lstat.nlink !== 1 || lstat.size > MAX_PERSONAL_FLAGS_BYTES) return null
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
    fd = fs.openSync(cleanFile, flags)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_PERSONAL_FLAGS_BYTES) return null
    if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0)) return null
    const buf = Buffer.alloc(stat.size + 1)
    let total = 0
    while (total < buf.length) {
      const n = fs.readSync(fd, buf, total, buf.length - total, total)
      if (n === 0) break
      total += n
      if (total > MAX_PERSONAL_FLAGS_BYTES) return null
    }
    return buf.subarray(0, total).toString('utf8')
  } catch { return null }
  finally { if (fd !== undefined) { try { fs.closeSync(fd) } catch {} } }
}

/** The valid flags in the file, or {} when there is no usable file. */
export function readPersonalFlags(file, options) {
  const readFile = options && typeof options === 'object' ? options.readFile : undefined
  let data
  try {
    if (typeof file !== 'string' || !file || file.includes('\0') || /[\\/]$/.test(file)) return {}
    const raw = typeof readFile === 'function' ? readFile(file, 'utf8') : readSafeFlagsFile(file)
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_PERSONAL_FLAGS_BYTES) return {}
    data = JSON.parse(raw)
  } catch { return {} }
  const source = data && typeof data === 'object' && !Array.isArray(data)
    ? (Object.hasOwn(data, 'flags') && data.flags && typeof data.flags === 'object' && !Array.isArray(data.flags) ? data.flags : data)
    : {}
  const flags = {}
  for (const [name, value] of Object.entries(source)) if (NAME.test(name) && typeof value === 'string' && VALUE.test(value)) flags[name] = value
  return flags
}

/** Fills the env with the file's flags that the env does not already set (an empty string counts as not set). Returns { applied, kept }. */
export function applyPersonalFlags(env, file, options) {
  const applied = [], kept = []
  if (!env || typeof env !== 'object') return { applied, kept }
  for (const [name, value] of Object.entries(readPersonalFlags(file, options))) {
    if (Object.hasOwn(env, name) && typeof env[name] === 'string' && env[name] !== '') { kept.push(name); continue }
    env[name] = value; applied.push(name)
  }
  return { applied, kept }
}

export const describePersonalFlags = result => {
  const applied = Array.isArray(result?.applied) ? result.applied.length : 0
  const kept = Array.isArray(result?.kept) ? result.kept.length : 0
  return `personal flags: ${applied} set from settings, ${kept} kept (explicitly set)`
}
