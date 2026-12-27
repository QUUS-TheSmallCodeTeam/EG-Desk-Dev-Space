// Memory upkeep (flag EGDESK_MEMORY_UPKEEP, default off): the private file that keeps what is left to do over a restart. References only (ids, codes, file places), never what a person said
// and never a memory's text. The file is made the first time there is something to keep; a broken one is set aside, one from a newer version is left alone.
import { randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hasSymlinkAncestorSync, isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { secretsIn } from './egdesk-secret-mask.mjs'

export const UPKEEP_QUEUE_FILE = 'egdesk-memory-upkeep-queue.json'
export const UPKEEP_QUEUE_LIMITS = Object.freeze({ bytes: 512 * 1024, items: 200, done: 200, seen: 200, pages: 200 })
export const UPKEEP_ITEM_STATES = Object.freeze(['pending', 'running', 'failed_permanent'])

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value, max = 300) => typeof value === 'string' && value.length > 0 && value.length <= max
const textOrNull = value => value === null || text(value)
const validItem = item => plain(item) && text(item.id) && text(item.jobKey, 1400) && ['turn', 'file'].includes(item.kind) && UPKEEP_ITEM_STATES.includes(item.status) && plain(item.payload)
  && Number.isInteger(item.attempts) && item.attempts >= 0 && Number.isInteger(item.maxAttempts) && item.maxAttempts > 0
  && ['agentProfileId', 'conversationId', 'runId', 'answerId', 'engineId', 'lastError', 'notifiedAt'].every(key => textOrNull(item[key] ?? null))
const refuse = code => Object.assign(new Error('The memory upkeep list cannot be used'), { code })

export function openUpkeepQueue({ dataDir, now = Date.now, log = () => {} } = {}) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || dataDir.includes('\0')) throw new TypeError('a data directory is required')
  const folder = path.join(dataDir, 'settings')
  // Where the file really is. No link of anybody's on the way; the system's own (/tmp and /var on a Mac) are followed, or the file would be saved and then not be known again.
  const place = () => {
    if (hasSymlinkAncestorSync(folder)) throw refuse('NOT_PRIVATE')
    let real = folder
    try { real = realpathSync.native(folder) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    return path.join(real, UPKEEP_QUEUE_FILE)
  }
  const empty = () => ({ items: [], done: [], seen: {}, pages: [] })
  let state = null, usable = true
  const setAside = why => {
    try { const file = place(); renameSync(file, `${file}.corrupt-${Math.trunc(now())}-${randomBytes(4).toString('hex')}`) } catch { /* it stays, and is not read */ usable = false }
    log(`memory upkeep list ${why}: starting empty`)
  }
  function load() {
    if (state) return state
    state = empty()
    let raw
    try {
      const file = place()
      const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const info = fstatSync(fd)
        if (!info.isFile() || info.nlink !== 1 || info.size > UPKEEP_QUEUE_LIMITS.bytes || !isOwnedAndPrivate(file, info, 0o077)) throw refuse('NOT_PRIVATE')
        raw = readFileSync(fd, 'utf8')
      } finally { closeSync(fd) }
    } catch (error) {
      if (error?.code !== 'ENOENT') { usable = false; log('memory upkeep list is not a private file: left alone') }
      return state
    }
    let parsed
    try { parsed = JSON.parse(raw) } catch { setAside('unreadable'); return state }
    if (Number.isSafeInteger(parsed?.version) && parsed.version > 1) { usable = false; log('memory upkeep list is from a newer version: left alone'); return state }
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) { setAside('unreadable'); return state }
    // One that was being worked on when the app stopped is waiting again, with the attempts it had.
    state.items = parsed.items.filter(validItem).slice(0, UPKEEP_QUEUE_LIMITS.items).map(item => (item.status === 'running' ? { ...item, status: 'pending' } : item))
    state.done = (Array.isArray(parsed.done) ? parsed.done : []).filter(key => text(key, 1400)).slice(-UPKEEP_QUEUE_LIMITS.done)
    state.seen = Object.fromEntries(Object.entries(plain(parsed.seen) ? parsed.seen : {}).filter(([key, value]) => /^[0-9a-f]{64}$/.test(key) && /^[0-9a-f]{64}$/.test(value)).slice(-UPKEEP_QUEUE_LIMITS.seen))
    state.pages = (Array.isArray(parsed.pages) ? parsed.pages : []).filter(row => plain(row) && text(row.agentId) && text(row.pageId) && text(row.reason)).slice(-UPKEEP_QUEUE_LIMITS.pages)
    return state
  }
  function save() {
    load()
    if (!usable) throw refuse('UPKEEP_LIST_UNUSABLE')
    state.done = state.done.slice(-UPKEEP_QUEUE_LIMITS.done)
    state.pages = state.pages.slice(-UPKEEP_QUEUE_LIMITS.pages)
    state.seen = Object.fromEntries(Object.entries(state.seen).slice(-UPKEEP_QUEUE_LIMITS.seen))
    const bytes = Buffer.from(JSON.stringify({ version: 1, ...state }), 'utf8')
    if (bytes.length > UPKEEP_QUEUE_LIMITS.bytes) throw refuse('UPKEEP_LIST_FULL')
    if (hasSymlinkAncestorSync(folder)) throw refuse('NOT_PRIVATE')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(folder) || lstatSync(folder).isSymbolicLink()) throw refuse('NOT_PRIVATE')
    const file = place(), part = `${file}.${randomUUID()}.tmp`
    let fd = null
    try {
      fd = openSync(part, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600)
      writeFileSync(fd, bytes); fsyncSync(fd); closeSync(fd); fd = null
      renameSync(part, file)
    } catch (error) {
      if (fd !== null) try { closeSync(fd) } catch { /* the error below says it */ }
      try { unlinkSync(part) } catch { /* not made, or moved already */ }
      throw error
    }
  }
  return {
    get usable() { load(); return usable },
    get state() { return load() },
    save,
    /** Puts one job on the list, or answers false: full of work that still waits, or something in it that must not be kept. Room is made by dropping the oldest one that was given up. */
    add(item) {
      load()
      if (!usable || !validItem(item) || secretsIn(JSON.stringify(item.payload)).length) return false
      const before = state.items
      if (before.length >= UPKEEP_QUEUE_LIMITS.items) {
        const old = before.findIndex(row => row.status === 'failed_permanent')
        if (old < 0) { log('memory upkeep list is full: one job was not taken'); return false }
        state.items = before.filter((_, index) => index !== old)
      }
      state.items = [...state.items, item]
      try { save(); return true } catch (error) { state.items = before; log(`memory upkeep list could not be saved (${error?.code ?? 'error'})`); return false }
    },
  }
}
