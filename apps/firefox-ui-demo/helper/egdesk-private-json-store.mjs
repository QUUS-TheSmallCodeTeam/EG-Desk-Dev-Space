import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { hasSymlinkAncestorSync, isOwnedAndPrivate } from './egdesk-private-files.mjs'

// One small JSON file in the private settings directory, same conventions as the key, usage and calibration files:
// mode 0600, private directory, atomic write (private temp file, fsync, rename), never follows links, a damaged file is
// set aside (not trusted, not deleted), a file from a newer version is left untouched and never overwritten.
// Opening never throws; a broken store only means nothing is kept on disk (memory still works for this run).
// openPrivateJsonStore({ dataDir, file, version, maxBytes, empty, normalize(data) -> data, log?, now? })
//   -> { status, data (a copy), save(data) -> boolean }
// status: 'saved' | 'missing' | 'recovered' | 'unsupported' | 'unavailable'
const errorCode = error => (typeof error?.code === 'string' && error.code) || error?.name || 'Error'
const defaultLog = message => { try { process.stderr.write(`[egdesk-store] ${message}\n`) } catch {} }

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })

function hasUnsafeKeys(value, depth = 0) {
  if (depth > 64) return true
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => hasUnsafeKeys(item, depth + 1))
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key) || hasUnsafeKeys(value[key], depth + 1)) return true
  }
  return false
}

function isSafeFileName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255
    && !name.includes('\0') && !name.includes('/') && !name.includes('\\')
    && name !== '.' && name !== '..' && path.basename(name) === name
}

export function openPrivateJsonStore(options = {}) {
  const { dataDir, file: name, version, maxBytes, empty, normalize, log = defaultLog, now = Date.now } = options && typeof options === 'object' ? options : {}
  const say = message => { try { log(message) } catch {} }
  const safeMaxBytes = Number.isSafeInteger(maxBytes) && maxBytes >= 64 ? maxBytes : 64 * 1024
  const safeNow = () => {
    try {
      const ts = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isSafeInteger(ts) && ts >= 0) return ts
    } catch {}
    return Date.now()
  }
  let status = 'unavailable', dir = null, file = null, writable = false, data = normalize(empty())
  try {
    if (!isSafeFileName(name)) throw Object.assign(new Error('file must be a single safe filename'), { code: 'INVALID_FILE_NAME' })
    if (typeof dataDir !== 'string' || !dataDir || dataDir.includes('\0') || !path.isAbsolute(dataDir)) throw Object.assign(new Error('dataDir must be absolute'), { code: 'INVALID_DATA_DIR' })
    const targetDir = path.resolve(dataDir)
    if (hasSymlinkAncestorSync(targetDir)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    let existing = null
    try { existing = lstatSync(targetDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    if (!existing) {
      mkdirSync(targetDir, { recursive: true, mode: 0o700 })
      if (hasSymlinkAncestorSync(targetDir)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    }
    const stat = lstatSync(targetDir)
    dir = realpathSync.native(targetDir)
    if (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedAndPrivate(dir, stat, 0o077)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    file = path.join(dir, name)
  } catch (error) { say(`${String(name ?? 'store')} unavailable (${errorCode(error)})`); dir = null; file = null }
  if (file) {
    let fd
    try {
      try { fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)) } catch (error) { if (error.code === 'ENOENT') { status = 'missing'; writable = true } else throw error }
      if (fd !== undefined) {
        const info = fstatSync(fd)
        if (!info.isFile() || info.nlink !== 1 || !isOwnedAndPrivate(file, info, 0o077) || info.size > safeMaxBytes * 2) throw new Error('not a private regular file')
        const buffer = Buffer.alloc(info.size); let read = 0
        while (read < buffer.length) { const n = readSync(fd, buffer, read, buffer.length - read, read); if (n === 0) break; read += n }
        const parsed = JSON.parse(UTF8_STRICT.decode(buffer.subarray(0, read)))
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasUnsafeKeys(parsed)) throw new Error('invalid payload')
        if (Number.isSafeInteger(parsed.version) && parsed.version > version) { status = 'unsupported'; say(`${name} is from a newer EG-Desk; it is left as is`) }
        else if (parsed.version !== version) throw new Error('unknown version')
        else { data = normalize(parsed); status = 'saved'; writable = true }
      }
    } catch (error) {
      const aside = `${name}.corrupt-${safeNow()}-${randomBytes(4).toString('hex')}`
      try { renameSync(file, path.join(dir, aside)); status = 'recovered'; writable = true; say(`${name} was not valid; kept it as ${aside}`) }
      catch (moveError) {
        if (moveError?.code === 'ENOENT') {
          status = 'recovered'; writable = true
          say(`${name} was already set aside by another writer; continuing cleanly`)
        } else {
          status = 'unavailable'; say(`${name} could not be read (${errorCode(error)}/${errorCode(moveError)})`)
        }
      }
    } finally { if (fd !== undefined) { try { closeSync(fd) } catch {} } }
  }
  function write(next) {
    if (hasSymlinkAncestorSync(dir)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    const dirStat = lstatSync(dir)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || !isOwnedAndPrivate(dir, dirStat, 0o077)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    const body = `${JSON.stringify({ ...next, version }, (_k, v) => (typeof v === 'string' && !v.isWellFormed() ? v.toWellFormed() : v))}\n`
    if (Buffer.byteLength(body) > safeMaxBytes) throw Object.assign(new Error('too large'), { code: 'TOO_LARGE' })
    const tmp = path.join(dir, `${name}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`)
    let fd = null
    try {
      fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600)
      const bytes = Buffer.from(body, 'utf8'); let written = 0
      while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
      fsyncSync(fd); closeSync(fd); fd = null
      renameSync(tmp, file)
    } catch (error) { if (fd !== null) { try { closeSync(fd) } catch {} } try { unlinkSync(tmp) } catch {} throw error }
  }
  return Object.freeze({
    get status() { return status },
    get data() { return structuredClone(data) },
    // Normalizes, then writes. Returns false (and keeps the old data) when the store cannot hold it or is unavailable.
    save(next) {
      try {
        const clean = normalize(next)
        if (!writable || !file) return false // nothing can be kept: the caller must treat the write as not done
        write(clean)
        data = clean
        return true
      } catch (error) { say(`${name} could not be saved (${errorCode(error)})`); return false }
    },
  })
}
