import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { isOwnedAndPrivate } from './egdesk-private-files.mjs'

// The person's own decision model API key (OpenAI project key), kept apart
// from every other EG-Desk store so no export, sync or log path carries it.
// - One file, mode 0600, in a private 0700 directory that is not a symlink.
// - Writes are atomic (private temp file, fsync, rename), the same routine as
//   egdesk-bridge-settings.mjs.
// - The key leaves this module only through getApiKey(), for the decision
//   client's Authorization header. Status, logs and hints never contain it.
// The OS keychain is not used yet: EG-Desk has no keychain write path today.

export const DECISION_CREDENTIAL_FILE = 'egdesk-decision-credential.json'
// The Gemini (Google AI Studio) key is a separate file: switching provider never reads or overwrites the other provider's key.
export const GEMINI_DECISION_CREDENTIAL_FILE = 'egdesk-decision-credential-gemini.json'
// The Gemini paid-tier key lives in its own 0600 file so paid and free keys stay strictly isolated and never fall back to each other.
export const GEMINI_PAID_DECISION_CREDENTIAL_FILE = ['egdesk', 'decision-credential-gemini-paid.json'].join('-')
export const DECISION_CREDENTIAL_VERSION = 1
export const MAX_DECISION_CREDENTIAL_BYTES = 4096
// Printable ASCII without spaces, 20 to 512 characters (OpenAI project keys
// fit; the exact prefix is not assumed because key formats change).
const KEY_PATTERN = /^[\x21-\x7e]{20,512}$/

export function validDecisionApiKey(value) {
  return typeof value === 'string' && KEY_PATTERN.test(value)
}

/**
 * decisionKeyCompany(value) → 'gemini' | 'openai' | 'other' | null: whose key this plainly is, by its first letters only (the one question asked before a key is sent to a company).
 * Gemini: AIza… (standard keys) and AQ.… (the auth keys AI Studio makes now). OpenAI: sk-…, except sk-ant-… and sk-or-…, which are other companies'. null: the letters say nothing.
 */
export function decisionKeyCompany(value) {
  if (!validDecisionApiKey(value)) return null
  if (/^(?:AIza|AQ\.)/.test(value)) return 'gemini'
  if (/^sk-(?:ant|or)-/.test(value)) return 'other'
  return value.startsWith('sk-') ? 'openai' : null
}

// '…' and the last four characters: enough to tell keys apart in settings.
export function decisionKeyHint(value) {
  return validDecisionApiKey(value) ? `…${value.slice(-4)}` : null
}

class CredentialContentError extends Error {}
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const errorCode = error => (typeof error?.code === 'string' && error.code) || error?.name || 'Error'
const defaultLog = message => { try { process.stderr.write(`[egdesk-decision] ${message}\n`) } catch {} }

function readPrivateFile(file) {
  if (typeof file !== 'string' || file.includes('\0')) throw new CredentialContentError('invalid path')
  let fd
  try { fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)) }
  catch (error) {
    if (error.code === 'ENOENT') return { missing: true }
    if (error.code === 'ELOOP') throw new CredentialContentError('a symbolic link')
    throw error
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || !isOwnedAndPrivate(file, info, 0o077)) throw new CredentialContentError('not a private regular file')
    if (info.size > MAX_DECISION_CREDENTIAL_BYTES) throw new CredentialContentError('too large')
    const buffer = Buffer.alloc(Math.min(info.size, MAX_DECISION_CREDENTIAL_BYTES) + 1)
    let read = 0
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read)
      if (count === 0) break
      read += count
    }
    if (read > MAX_DECISION_CREDENTIAL_BYTES) throw new CredentialContentError('too large')
    return { text: buffer.subarray(0, read).toString('utf8'), mtimeMs: info.mtimeMs }
  } finally { closeSync(fd) }
}

const DEFAULT_FILE = DECISION_CREDENTIAL_FILE
function parseCredential(text, provider = 'openai') {
  let data
  try { data = JSON.parse(text) } catch { throw new CredentialContentError('not JSON') }
  if (!record(data)) throw new CredentialContentError('not an object')
  if (Number.isSafeInteger(data.version) && data.version > DECISION_CREDENTIAL_VERSION) return { unsupported: true }
  if (data.version !== DECISION_CREDENTIAL_VERSION || data.provider !== provider || !validDecisionApiKey(data.apiKey)) {
    throw new CredentialContentError('not a decision credential')
  }
  return { apiKey: data.apiKey, savedAt: Number.isSafeInteger(data.savedAt) ? data.savedAt : null }
}

/**
 * openDecisionCredentialStore({ dataDir, log?, now? }) → store
 * store.status: 'configured' | 'missing' | 'recovered' (a damaged file was set
 *   aside) | 'unsupported' (newer version, left untouched) | 'unreadable' |
 *   'unavailable' (directory refused).
 * store.writable, store.hint(), store.savedAt(), store.getApiKey()
 * store.save(apiKey) → true when saved; false on I/O failure. Throws TypeError
 *   for a value that is not a plausible key (never echoed).
 * store.clear() → true when no key file remains.
 */
// keyFile (optional, Gemini only; temporary env name EGDESK_GEMINI_DECISION_KEY_FILE): a private file with one GEMINI_API_KEY=... line,
// read only while the store holds no saved key. Never written or removed by the store; the key stays out of every message.
function readKeyFileLine(keyFile) {
  try {
    const read = readPrivateFile(keyFile)
    if (read.missing) return null
    const m = /^\s*(?:GEMINI_API_KEY|GOOGLE_API_KEY)=(\S+)\s*$/m.exec(read.text)
    return m && validDecisionApiKey(m[1]) ? { apiKey: m[1], savedAt: Number.isFinite(read.mtimeMs) ? Math.floor(read.mtimeMs) : null } : null
  } catch { return null }
}

const CREDENTIAL_FILES = Object.freeze({
  openai: DEFAULT_FILE,
  gemini: GEMINI_DECISION_CREDENTIAL_FILE,
  gemini_paid: GEMINI_PAID_DECISION_CREDENTIAL_FILE,
})

export function openDecisionCredentialStore(options = {}) {
  const { dataDir, log = defaultLog, now = Date.now, provider = 'openai', keyFile: rawKeyFile = null, keyFileName = null, keyFilePriority = false, existingStore = null } =
    record(options) ? options : {}
  let keyFile = rawKeyFile
  if (typeof provider !== 'string' || !Object.hasOwn(CREDENTIAL_FILES, provider)) throw new TypeError('provider must be openai, gemini or gemini_paid')
  if (existingStore && provider === 'gemini') return existingStore
  const DECISION_CREDENTIAL_FILE = CREDENTIAL_FILES[provider]
  const say = message => { try { log(message) } catch {} }
  const safeNow = () => {
    try { const value = now(); return Number.isSafeInteger(value) && value >= 0 ? value : Date.now() } catch { return Date.now() }
  }
  let status = 'unavailable', writable = false, dir = null, file = null
  let apiKey = null, savedAt = null, source = null // source: 'saved' (the store's own file) | 'file' (the Gemini key file) | null
  try {
    if (typeof dataDir !== 'string' || dataDir.includes('\0') || !path.isAbsolute(dataDir)) throw Object.assign(new Error('dataDir must be absolute'), { code: 'INVALID_DATA_DIR' })
    const targetDir = path.resolve(dataDir)
    let existing = null
    try { existing = lstatSync(targetDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    if (!existing) mkdirSync(targetDir, { recursive: true, mode: 0o700 })
    const stat = lstatSync(targetDir)
    dir = realpathSync.native(targetDir)
    if (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedAndPrivate(dir, stat, 0o077)) throw Object.assign(new Error('not private'), { code: 'NOT_PRIVATE' })
    file = path.join(dir, DECISION_CREDENTIAL_FILE)
  } catch (error) {
    say(`decision credential directory unavailable (${errorCode(error)}); the decision model stays off`)
    dir = null; file = null
  }
  if (file) {
    try {
      const read = readPrivateFile(file)
      if (read.missing) { status = 'missing'; writable = true }
      else {
        const parsed = parseCredential(read.text, provider)
        if (parsed.unsupported) {
          status = 'unsupported'
          say(`${DECISION_CREDENTIAL_FILE} is from a newer EG-Desk; it is left as is and the decision model stays off`)
        } else {
          ({ apiKey, savedAt } = parsed)
          status = 'configured'; writable = true; source = 'saved'
        }
      }
    } catch (error) {
      if (error instanceof CredentialContentError) {
        const aside = `${DECISION_CREDENTIAL_FILE}.corrupt-${safeNow()}-${randomBytes(4).toString('hex')}`
        try {
          renameSync(file, path.join(dir, aside))
          status = 'recovered'; writable = true
          say(`${DECISION_CREDENTIAL_FILE} was not a valid credential (${error.message}); kept it as ${aside}`)
        } catch (moveError) {
          status = 'unreadable'
          say(`${DECISION_CREDENTIAL_FILE} was not a valid credential (${error.message}) and could not be set aside (${errorCode(moveError)})`)
        }
      } else {
        status = 'unreadable'
        say(`${DECISION_CREDENTIAL_FILE} could not be read (${errorCode(error)}); the decision model stays off`)
      }
    }
  }

  // keyFileName: default key file inside the canonical (realpath) store dir, so a dataDir spelled with different case still passes the canonical-path check.
  // Free/legacy Gemini only ('gemini'); 'gemini_paid' never reads or overwrites any free keyFile.
  if (provider === 'gemini' && keyFile === null && dir && typeof keyFileName === 'string' && keyFileName !== '.' && keyFileName !== '..' && /^[A-Za-z0-9._-]+$/.test(keyFileName)) keyFile = path.join(dir, keyFileName)
  // keyFilePriority (round l, L121, flag EGDESK_DECISION_PROVIDER_UI): a valid key file wins over a saved key and is never overwritten or removed; save() and clear() then refuse (source 'file').
  if ((apiKey === null || keyFilePriority === true) && provider === 'gemini' && typeof keyFile === 'string' && !keyFile.includes('\0') && path.isAbsolute(keyFile)) {
    const fromFile = readKeyFileLine(keyFile)
    if (fromFile) { ({ apiKey, savedAt } = fromFile); status = 'configured'; source = 'file' }
  }

  function write(next) {
    const body = `${JSON.stringify({ version: DECISION_CREDENTIAL_VERSION, provider, apiKey: next.apiKey, savedAt: next.savedAt }, null, 2)}\n`
    const tmp = path.join(dir, `${DECISION_CREDENTIAL_FILE}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`)
    let fd = null
    try {
      fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600)
      const bytes = Buffer.from(body, 'utf8')
      let written = 0
      while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
      fsyncSync(fd)
      closeSync(fd); fd = null
      renameSync(tmp, file)
    } catch (error) {
      if (fd !== null) { try { closeSync(fd) } catch {} }
      try { unlinkSync(tmp) } catch {}
      throw error
    }
    try { const dirFd = openSync(dir, 'r'); try { fsyncSync(dirFd) } finally { closeSync(dirFd) } } catch {}
  }

  return Object.freeze({
    get status() { return status },
    get writable() { return writable },
    get source() { return source },
    hint() { return decisionKeyHint(apiKey) },
    savedAt() { return savedAt },
    getApiKey() { return apiKey },
    save(value) {
      if (!validDecisionApiKey(value)) throw new TypeError('Not a plausible decision model API key')
      if (!writable || !file || (keyFilePriority === true && source === 'file')) return false
      const next = { apiKey: value, savedAt: safeNow() }
      try { write(next) }
      catch (error) {
        say(`${DECISION_CREDENTIAL_FILE} could not be saved (${errorCode(error)})`)
        return false
      }
      apiKey = next.apiKey; savedAt = next.savedAt; status = 'configured'; source = 'saved'
      return true
    },
    clear() {
      if (!writable || !file || (keyFilePriority === true && source === 'file')) return false
      try { unlinkSync(file) }
      catch (error) {
        if (error.code !== 'ENOENT') { say(`${DECISION_CREDENTIAL_FILE} could not be removed (${errorCode(error)})`); return false }
      }
      apiKey = null; savedAt = null; source = null
      if (writable) status = 'missing'
      return true
    },
  })
}

/**
 * Dynamic Gemini tier wrapper (Z-GEMINI-DUAL-KEY, flag EGDESK_DECISION_GEMINI_TIER).
 * Delegates every read/write to paidStore or freeStore based on getTier() ('free' → freeStore, else paidStore).
 * Fail-closed privacy invariant: never falls back from paid to free or from free to paid when the active slot is empty.
 */
export function createGeminiTierCredentialStore(options = {}) {
  const { paidStore, freeStore, getTier } = record(options) ? options : {}
  if (!record(paidStore) || !record(freeStore) || typeof getTier !== 'function') {
    throw new TypeError('paidStore, freeStore and getTier are required')
  }
  const active = () => (getTier() === 'free' ? freeStore : paidStore)
  return Object.freeze({
    get status() { return active().status },
    get writable() { return active().writable },
    get source() { return active().source },
    get tier() { return getTier() === 'free' ? 'free' : 'paid' },
    hint() { return active().hint() },
    savedAt() { return active().savedAt() },
    getApiKey() { return active().getApiKey() },
    save(value) { return active().save(value) },
    clear() { return active().clear() },
  })
}
