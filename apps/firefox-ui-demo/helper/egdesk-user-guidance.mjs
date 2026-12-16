import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { standingLine } from './egdesk-nunchi.mjs'
import { hasSymlinkAncestorSync, isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { secretsIn } from './egdesk-secret-mask.mjs'

// L7 u1 (U17): the person's USER GUIDANCE RECORD, up to the conversation ('위': all conversations of this person; the Agent's own guidance, 'below', is out of scope).
//
// What the record holds, and nothing more: a candidate guidance from a reaction the decision model read (egdesk-nunchi.mjs), as CLOSED words (guidance, value, kind, strength), its source
// as a REFERENCE (the chat message ref and conversation, never the person's words) with the time, and its status history. A candidate is never applied by itself: the person (or the host on the
// person's explicit action) applies it; an applied guidance is told to the engine in every conversation, and can be reverted at any time (the record keeps it as reverted, so what was in effect
// when is still known). Nothing leaves this file and nothing here calls a model.
//   status: candidate -> applied | dismissed;  applied -> reverted;  reverted -> applied;  dismissed -> candidate
// Proposal (not built): when to apply by itself. See reports/l7-u1.md §4.
export const GUIDANCE_FILE = 'egdesk-user-guidance.json'
export const GUIDANCE_LIMITS = Object.freeze({ entries: 100, sources: 5, history: 20 })
export const GUIDANCE_KINDS = Object.freeze(['language', 'length', 'format', 'repeated_question', 'scope'])
export const GUIDANCE_STATUSES = Object.freeze(['candidate', 'applied', 'reverted', 'dismissed'])
const NEXT = Object.freeze({ candidate: ['applied', 'dismissed'], applied: ['reverted'], reverted: ['applied'], dismissed: ['candidate'] })
const VALUES = Object.freeze({ language: ['korean', 'english', 'japanese', 'chinese'], length: ['less', 'more'], scope: ['less', 'more'], format: [null], repeated_question: [null] })
const sha = text => createHash('sha256').update(text).digest('hex')
const iso = ms => {
  const num = Number(ms)
  return Number.isFinite(num) && Math.abs(num) <= 8.64e15 ? new Date(num).toISOString() : new Date(Date.now()).toISOString()
}
const isId = id => typeof id === 'string' && /^ug-[0-9a-f]{12}$/.test(id)
const KIND_RE = /^[a-z][a-z0-9_-]{0,39}$/
const SOURCE_REF_RE = /^chat-message:[A-Za-z0-9._:-]{1,120}$/
const CTRL_RE = /[\u0000-\u001f\u007f\u2028\u2029]/
const MAX_GUIDANCE_BYTES = 256 * 1024
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function hasUnsafeKeys(value, depth = 0) {
  if (depth > 32) return true
  if (!value || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some(item => hasUnsafeKeys(item, depth + 1))
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key) || hasUnsafeKeys(value[key], depth + 1)) return true
  }
  return false
}

function isSafeThreadRef(thread) {
  return typeof thread === 'string' && thread.length > 0 && thread.length <= 200
    && thread.isWellFormed() && !CTRL_RE.test(thread) && secretsIn(thread).length === 0
}

const clean = entry => ({ id: entry.id, guidance: entry.guidance, value: entry.value ?? null, kind: entry.kind, strength: entry.strength, status: entry.status, seen: entry.seen,
  sources: entry.sources.map(s => ({ ref: s.ref, thread: s.thread, at: s.at })), createdAt: entry.createdAt, history: entry.history.map(h => ({ status: h.status, at: h.at, by: h.by })) })

/** createUserGuidanceStore({ dataDir, now?, log? }) -> { propose, list, get, setStatus, appliedLines, size } (file: <dataDir>/egdesk-user-guidance.json, 0600, atomic writes) */
export function createUserGuidanceStore(options = {}) {
  const { dataDir, now = Date.now, log = () => {} } = options && typeof options === 'object' ? options : {}
  if (typeof dataDir !== 'string' || !dataDir || dataDir.includes('\0')) throw new TypeError('a data directory is required')
  const cleanDataDir = path.resolve(dataDir)
  const safeNow = () => {
    try {
      const ts = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isFinite(ts) && ts >= 0 && ts <= 8.64e15) return Math.trunc(ts)
    } catch {}
    return Date.now()
  }
  const ensureSafeDir = create => {
    if (hasSymlinkAncestorSync(cleanDataDir)) {
      throw Object.assign(new Error('user guidance directory must not be a symbolic link'), { code: 'NOT_PRIVATE' })
    }
    let existing = null
    try { existing = lstatSync(cleanDataDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
    if (existing && (existing.isSymbolicLink() || !existing.isDirectory())) {
      throw Object.assign(new Error('user guidance directory must not be a symbolic link'), { code: 'NOT_PRIVATE' })
    }
    if (!existing) {
      if (!create) return null
      mkdirSync(cleanDataDir, { recursive: true, mode: 0o700 })
      if (hasSymlinkAncestorSync(cleanDataDir)) {
        throw Object.assign(new Error('user guidance directory must not be a symbolic link'), { code: 'NOT_PRIVATE' })
      }
      const created = lstatSync(cleanDataDir)
      if (created.isSymbolicLink() || !created.isDirectory()) {
        throw Object.assign(new Error('user guidance directory must not be a symbolic link'), { code: 'NOT_PRIVATE' })
      }
    }
    return realpathSync.native(cleanDataDir)
  }
  let entries = null
  let unsupportedVersion = false
  const isPlainObj = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
  const validSource = s => isPlainObj(s) && typeof s.ref === 'string' && SOURCE_REF_RE.test(s.ref) && isSafeThreadRef(s.thread) && typeof s.at === 'string'
  const validHistory = h => isPlainObj(h) && GUIDANCE_STATUSES.includes(h.status) && typeof h.at === 'string' && ['user', 'host', 'decision_model'].includes(h.by)
  const validEntry = e => isPlainObj(e) && isId(e.id) && GUIDANCE_KINDS.includes(e.guidance) && VALUES[e.guidance].includes(e.value ?? null)
    && typeof e.kind === 'string' && KIND_RE.test(e.kind)
    && ['clear', 'strong'].includes(e.strength)
    && GUIDANCE_STATUSES.includes(e.status)
    && Number.isSafeInteger(e.seen) && e.seen >= 1
    && typeof e.createdAt === 'string' && !Number.isNaN(Date.parse(e.createdAt))
    && Array.isArray(e.sources) && e.sources.every(validSource)
    && Array.isArray(e.history) && e.history.every(validHistory)
  const quarantine = targetFile => {
    if (!targetFile) return
    try {
      const st = lstatSync(targetFile)
      if (!st.isFile() && !st.isSymbolicLink()) return
      const stamp = safeNow()
      renameSync(targetFile, `${targetFile}.corrupt-${stamp}-${randomBytes(4).toString('hex')}`)
    } catch {}
  }
  const load = () => {
    if (entries) return entries
    entries = []
    let targetFile = null
    let text
    try {
      const safeDir = ensureSafeDir(false)
      if (!safeDir) return entries
      targetFile = path.join(safeDir, GUIDANCE_FILE)
      const fd = openSync(targetFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
      try {
        const st = fstatSync(fd)
        if (!st.isFile() || st.nlink !== 1 || st.size > MAX_GUIDANCE_BYTES || !isOwnedAndPrivate(targetFile, st, 0o077)) {
          throw Object.assign(new Error('user guidance store is not a private regular file'), { code: 'NOT_PRIVATE' })
        }
        text = readFileSync(fd, 'utf8')
      } finally { closeSync(fd) }
    } catch (error) {
      if (error?.code === 'ENOENT') return entries
      if (error?.code === 'ELOOP') quarantine(targetFile)
      log('user guidance store unreadable: starting empty')
      return entries
    }
    try {
      const raw = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (!isPlainObj(raw) || hasUnsafeKeys(raw)) {
        quarantine(targetFile)
        log('user guidance store unreadable: starting empty')
        return entries
      }
      if (Number.isSafeInteger(raw.version) && raw.version > 1) {
        unsupportedVersion = true
        log('user guidance store is from a newer version: left untouched')
        return entries
      }
      if (raw.version !== 1 || !Array.isArray(raw.entries)) {
        quarantine(targetFile)
        log('user guidance store unreadable: starting empty')
        return entries
      }
      entries = raw.entries.filter(validEntry).slice(-GUIDANCE_LIMITS.entries)
    } catch {
      quarantine(targetFile)
      entries = []
      log('user guidance store unreadable: starting empty')
    }
    return entries
  }
  const save = (nextEntries = entries) => {
    if (unsupportedVersion) throw Object.assign(new Error('user guidance store version unsupported'), { code: 'UNSUPPORTED_VERSION' })
    const safeDir = ensureSafeDir(true)
    const targetFile = path.join(safeDir, GUIDANCE_FILE)
    const tmp = `${targetFile}.${randomUUID()}.tmp`
    let fd = null
    try {
      const bytes = Buffer.from(JSON.stringify({ version: 1, entries: nextEntries }, null, 1), 'utf8')
      fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600)
      let written = 0
      while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
      fsyncSync(fd)
      closeSync(fd)
      fd = null
      renameSync(tmp, targetFile); chmodSync(targetFile, 0o600)
    } catch (error) {
      if (fd !== null) { try { closeSync(fd) } catch {} }
      try { unlinkSync(tmp) } catch {}
      throw error
    }
  }
  return Object.freeze({
    /**
     * propose({ guidance, value, kind, strength, sourceRef, thread }) -> entry | null
     * A reaction the decision model read, stored as a candidate. The same guidance and value again adds its source (at most five) and counts it (seen); an applied or dismissed one stays so.
     * Anything outside the closed words is refused (null): the record never holds free text.
     */
    propose(proposal = {}) {
      const { guidance, value = null, kind, strength, sourceRef, thread } = proposal && typeof proposal === 'object' ? proposal : {}
      if (!GUIDANCE_KINDS.includes(guidance) || !VALUES[guidance].includes(value ?? null) || typeof kind !== 'string' || !KIND_RE.test(kind) || !['clear', 'strong'].includes(strength)) return null
      if (typeof sourceRef !== 'string' || !SOURCE_REF_RE.test(sourceRef) || !isSafeThreadRef(thread)) return null
      const list = load(), at = iso(safeNow()), id = `ug-${sha(`${guidance}|${value ?? ''}`).slice(0, 12)}`
      const existingIdx = list.findIndex(e => e.id === id)
      if (existingIdx >= 0 && list[existingIdx].sources.some(s => s.ref === sourceRef)) return clean(list[existingIdx])
      const nextEntries = list.slice()
      let updated
      if (existingIdx >= 0) {
        const existing = list[existingIdx]
        updated = { ...existing, seen: existing.seen + 1, sources: [...existing.sources, { ref: sourceRef, thread, at }].slice(-GUIDANCE_LIMITS.sources), strength: strength === 'strong' ? 'strong' : existing.strength }
        nextEntries[existingIdx] = updated
      } else {
        updated = { id, guidance, value: value ?? null, kind, strength, status: 'candidate', seen: 1, sources: [{ ref: sourceRef, thread, at }], createdAt: at, history: [{ status: 'candidate', at, by: 'decision_model' }] }
        nextEntries.push(updated)
        while (nextEntries.length > GUIDANCE_LIMITS.entries) nextEntries.shift()
      }
      try { save(nextEntries) } catch (error) { log(`user guidance not saved: ${error?.code ?? 'error'}`); return null }
      entries = nextEntries
      return clean(updated)
    },
    list(filter = {}) { const { status = null } = filter && typeof filter === 'object' ? filter : {}; return load().filter(e => !status || e.status === status).map(clean) },
    get(id) { const e = load().find(x => x.id === id); return e ? clean(e) : null },
    /** setStatus(id, status, by) -> { ok, entry? , reason? }: only the transitions above; `by` is 'user' for a person's action. */
    setStatus(id, status, by = 'user') {
      if (!isId(id) || !GUIDANCE_STATUSES.includes(status)) return { ok: false, reason: 'invalid' }
      const list = load()
      const idx = list.findIndex(x => x.id === id)
      if (idx < 0) return { ok: false, reason: 'not_found' }
      const e = list[idx]
      if (!NEXT[e.status].includes(status)) return { ok: false, reason: 'transition_refused' }
      const updated = { ...e, status, history: [...e.history, { status, at: iso(safeNow()), by: by === 'user' ? 'user' : 'host' }].slice(-GUIDANCE_LIMITS.history) }
      const nextEntries = list.slice()
      nextEntries[idx] = updated
      try { save(nextEntries) } catch (error) { log(`user guidance not saved: ${error?.code ?? 'error'}`); return { ok: false, reason: 'not_saved' } }
      entries = nextEntries
      return { ok: true, entry: clean(updated) }
    },
    /** appliedLines() -> the closed lines of the guidance the person applied (what every conversation tells the engine), one per kind of guidance. */
    // One line per kind of guidance: where the person applied two that disagree (shorter and fuller replies, two languages), the one applied last is the one in effect.
    appliedLines() {
      const latest = new Map()
      for (const e of load().filter(x => x.status === 'applied')) {
        const parsedAt = Date.parse([...e.history].reverse().find(h => h.status === 'applied')?.at ?? e.createdAt)
        const at = Number.isFinite(parsedAt) ? parsedAt : -Infinity
        const kept = latest.get(e.guidance)
        if (!kept || at >= kept.at) latest.set(e.guidance, { at, e })
      }
      return [...latest.values()].map(({ e }) => standingLine(e.guidance, e.value)).filter(Boolean)
    },
    size() { return load().length },
  })
}

/**
 * createUserGuidanceHttpHandler({ store, enabled, port, guard, readJson, send }) -> async (req, res, url) => boolean
 * GET  /v1/user-guidance                       the record (closed words, sources by reference, history)
 * GET  /v1/user-guidance/receipts?recent=5      what the nunchi did on the latest turns (u3: turns it did not start included, with the reason)
 * POST /v1/user-guidance/<id>/<action>         action: apply | revert | dismiss | restore   (the person's explicit action)
 * Off (404) unless enabled(); loopback only (the bridge's guard); no body is read for the action.
 */
export const USER_GUIDANCE_PATH = '/v1/user-guidance'
const ACTIONS = Object.freeze({ apply: 'applied', revert: 'reverted', dismiss: 'dismissed', restore: 'candidate' })
export function createUserGuidanceHttpHandler({ store, enabled = () => false, port = 39218, guard, send, receipts = null } = {}) {
  if (!store) throw new TypeError('a user guidance store is required')
  return async (req, res, url) => {
    if (url.pathname !== USER_GUIDANCE_PATH && !url.pathname.startsWith(`${USER_GUIDANCE_PATH}/`)) return false
    const writable = () => Boolean(res && !res.destroyed && !res.writableEnded && !res.headersSent)
    const reply = (code, body) => { if (writable()) send(res, code, body); return true }
    if (!guard(req, port)) return reply(403, { status: 'refused', reason: 'loopback-required' })
    let on = false
    try { on = enabled() === true } catch { on = false }
    if (!on) return reply(404, { status: 'off' })
    // GET /v1/user-guidance/receipts?recent=5 (u3, for checking the feature in the real window): what the nunchi did on the latest turns, closed words and numbers only, never what anybody wrote
    if (url.pathname === `${USER_GUIDANCE_PATH}/receipts`) {
      if (req.method !== 'GET') { if (writable()) res.setHeader?.('Allow', 'GET'); return reply(405, { status: 'refused', reason: 'get-required' }) }
      if (typeof receipts !== 'function') return reply(404, { status: 'off' })
      const rawRecent = url.searchParams.get('recent')
      const asked = rawRecent === null ? 5 : Number(rawRecent)
      const recent = Number.isSafeInteger(asked) && asked >= 1 && asked <= 20 ? asked : 5
      return reply(200, { status: 'ok', receipts: receipts(recent) })
    }
    if (url.pathname === USER_GUIDANCE_PATH) {
      if (req.method !== 'GET') { if (writable()) res.setHeader?.('Allow', 'GET'); return reply(405, { status: 'refused', reason: 'get-required' }) }
      return reply(200, { status: 'ok', entries: store.list() })
    }
    const [, , , id, action] = url.pathname.split('/')
    if (req.method !== 'POST') { if (writable()) res.setHeader?.('Allow', 'POST'); return reply(405, { status: 'refused', reason: 'post-required' }) }
    if (!isId(id) || !Object.hasOwn(ACTIONS, action) || url.pathname.split('/').length !== 5) return reply(400, { status: 'invalid' })
    const done = store.setStatus(id, ACTIONS[action], 'user')
    return done.ok ? reply(200, { status: 'ok', entry: done.entry }) : reply(done.reason === 'not_found' ? 404 : 409, { status: 'refused', reason: done.reason })
  }
}
