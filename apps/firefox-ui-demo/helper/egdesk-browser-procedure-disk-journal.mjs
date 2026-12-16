// Round g2: the act journal on disk (owner 2026-11-29: "메모리 헤비는 좀... 차라리 미리 디스크 저장해놓는게?").
// Same interface as the in-memory journal (record, lastRun) plus run(), lastRunOnCard(), runs(), forgetThread(), prune().
// One SQLite file next to the workflow store; nothing is kept in memory, so a run can be saved as a procedure after a restart.
// Retention: rows older than JOURNAL_RETENTION_DAYS go on open and every PRUNE_EVERY writes; a forgotten conversation takes its rows with it.
// Values: the tool service records a fill text only for a display-safe field. journalSafeEntry() checks again before every write, with the
// procedure draft's own rule (fieldDisplaySafe and not role password) plus a sensitive page region: otherwise the typed text, a
// target-value postcondition (usually the same text) and the target's value are dropped, so a password never reaches the disk.
// Not covered: page and navigation addresses are written as they are, query string included (no address redaction helper exists yet).
import { chmodSync, closeSync, constants, lstatSync, openSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { publicText } from './codex-chat-values.mjs'
import { authOpaqueOn, isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'
import { fieldDisplaySafe, isSensitiveLabel } from './egdesk-browser-reflex.mjs'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'
import { enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs'

export const JOURNAL_RETENTION_DAYS = 14
const MAX_RETENTION_DAYS = 365
const DAY_MS = 24 * 60 * 60 * 1000
const PRUNE_EVERY = 100
const MAX_RUNS_LISTED = 50
const MAX_ENTRY_BYTES = 64 * 1024
const MAX_ID_CHARS = 512
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const INVISIBLE_FORMAT_RE = /[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const cleanSensitive = value => String(value ?? '').replace(INVISIBLE_FORMAT_RE, '').normalize('NFKC').replace(INVISIBLE_FORMAT_RE, '')
const isHttpUrl = value => {
  if (typeof value !== 'string' || !value.trim()) return false
  try { const u = new URL(value); return u.protocol === 'http:' || u.protocol === 'https:' } catch { return false }
}
const host = url => { if (typeof url !== 'string') return ''; try { const u = new URL(url); return (u.protocol === 'http:' || u.protocol === 'https:') ? u.host : '' } catch { return '' } }
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const idOk = value => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_ID_CHARS && !value.includes('\0')
const isPasswordToken = value => typeof value === 'string' && value.trim().toLowerCase() === 'password'
const isSecretText = value => typeof value === 'string' && value.length > 0 && (value.includes('[REDACTED') || publicText(value, Infinity) !== value)

function stripUnsafeKeys(value, depth = 0, seen = new WeakSet()) {
  if (depth > 32) throw new TypeError('Journal entry nesting depth exceeded')
  if (typeof value === 'string') return value.isWellFormed() ? value : value.toWellFormed()
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) throw new TypeError('Circular journal entry')
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => stripUnsafeKeys(item, depth + 1, seen))
    const out = {}
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      out[key] = stripUnsafeKeys(value[key], depth + 1, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function assertRegularUnlinked(filePath, required) {
  let stat
  try { stat = lstatSync(filePath) } catch (error) {
    if (error?.code === 'ENOENT' && !required) return null
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
    throw new TypeError('Journal file must be a regular unlinked file')
  }
  return stat
}

/** The entry as it may be written: values only for a field that is safe to show. */
export function journalSafeEntry(entry) {
  if (!isRecord(entry)) return entry
  const cleanEntry = stripUnsafeKeys(entry)
  if (!isRecord(cleanEntry)) return entry
  const target = isRecord(cleanEntry.expectedTarget) ? cleanEntry.expectedTarget : {}
  const rawLabel = (typeof target.label === 'string' && target.label.trim()) || (typeof target.role === 'string' && target.role) || 'field'
  const label = cleanSensitive(rawLabel)
  const targetNameSensitive = typeof target.name === 'string' && target.name.trim() !== '' && isSensitiveLabel(cleanSensitive(target.name))
  const sensitiveRegion = isRecord(cleanEntry.facts) && cleanEntry.facts.sensitiveRegion === true
  const factsPassword = isRecord(cleanEntry.facts) && isPasswordToken(cleanEntry.facts.type)
  const secretText = isSecretText(cleanEntry.text)
  const postTextSecret = isRecord(cleanEntry.postcondition) && ['target-value', 'visible-text', 'url'].includes(cleanEntry.postcondition.kind) && isSecretText(cleanEntry.postcondition.value)
  const postBadUrl = isRecord(cleanEntry.postcondition) && cleanEntry.postcondition.kind === 'url' && typeof cleanEntry.postcondition.value === 'string' && cleanEntry.postcondition.value !== '' && !isHttpUrl(cleanEntry.postcondition.value)
  const targetValueSecret = isSecretText(target.value)
  const safe = fieldDisplaySafe({ displayValueSafe: cleanEntry.displaySafe === true, label }) && !targetNameSensitive && !isPasswordToken(target.role) && !isPasswordToken(target.type) && !factsPassword && !sensitiveRegion && !secretText
  const out = { ...cleanEntry }
  for (const urlKey of ['url', 'pageUrl', 'afterUrl']) {
    if (typeof out[urlKey] === 'string' && out[urlKey] !== '' && !isHttpUrl(out[urlKey])) delete out[urlKey]
  }
  if (typeof out.pageTitle === 'string' && isSecretText(out.pageTitle)) {
    out.pageTitle = publicText(out.pageTitle, 240)
  }
  if (!safe) delete out.text
  if (isRecord(out.postcondition)) {
    if (out.postcondition.kind === 'target-value' && (!safe || postTextSecret)) out.postcondition = { kind: 'target-value' }
    else if (out.postcondition.kind === 'visible-text' && postTextSecret) out.postcondition = { kind: 'visible-text' }
    else if (out.postcondition.kind === 'url' && (postBadUrl || postTextSecret)) out.postcondition = { kind: 'url' }
  }
  if (isRecord(out.expectedTarget)) {
    let nextTarget = out.expectedTarget
    if ('value' in nextTarget && (!safe || targetValueSecret)) nextTarget = { ...nextTarget, value: '' }
    if (typeof nextTarget.label === 'string' && isSecretText(nextTarget.label)) {
      nextTarget = { ...nextTarget, label: publicText(nextTarget.label, 240) }
    }
    if (typeof nextTarget.href === 'string' && nextTarget.href !== '' && !isHttpUrl(nextTarget.href)) {
      nextTarget = { ...nextTarget }
      delete nextTarget.href
    }
    out.expectedTarget = nextTarget
  }
  return out
}

export function openDiskActJournal({ filename, now = Date.now, retentionDays = JOURNAL_RETENTION_DAYS } = {}) {
  if (typeof filename !== 'string' || !filename.trim() || filename.includes('\0') || filename === ':memory:' || filename.startsWith('file:') || /[\\/]$/.test(filename)) {
    throw new TypeError('A journal file is required')
  }
  const cleanPath = path.resolve(filename)
  const parentDir = path.dirname(cleanPath)
  const baseName = path.basename(cleanPath)
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new TypeError('A journal file is required')
  }
  if (hasSymlinkAncestorSync(parentDir)) {
    throw new TypeError('Journal directory must not be a symbolic link')
  }
  let parentStat
  try { parentStat = lstatSync(parentDir) } catch { throw new TypeError('Journal directory must be a real directory') }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw new TypeError('Journal directory must not be a symbolic link')
  }
  const canonicalFile = path.join(realpathSync.native(parentDir), baseName)
  const sidecars = [`${canonicalFile}-wal`, `${canonicalFile}-shm`, `${canonicalFile}-journal`]
  assertRegularUnlinked(canonicalFile, false)
  for (const sidecar of sidecars) assertRegularUnlinked(sidecar, false)
  const fd = openSync(canonicalFile, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600)
  try { closeSync(fd) } catch { /* closed */ }
  assertRegularUnlinked(canonicalFile, true)
  try { chmodSync(canonicalFile, 0o600) } catch { /* best-effort tighten */ }
  const keepDays = typeof retentionDays === 'number' && Number.isFinite(retentionDays) && retentionDays > 0
    ? Math.min(MAX_RETENTION_DAYS, retentionDays)
    : JOURNAL_RETENTION_DAYS
  const safeNow = () => {
    try {
      const t = typeof now === 'function' ? Number(now()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }
  let db
  try {
    db = new DatabaseSync(canonicalFile)
    db.exec('PRAGMA busy_timeout = 5000')
    enableSqliteWalMode(db)
    for (const sidecar of sidecars) {
      if (assertRegularUnlinked(sidecar, false)) { try { chmodSync(sidecar, 0o600) } catch { /* best-effort tighten */ } }
    }
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
      throw Object.assign(new Error('Journal database failed integrity check; it was not reset'), { code: 'PROCEDURE_JOURNAL_CORRUPT' })
    }
    db.exec(`CREATE TABLE IF NOT EXISTS act_journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT, client_thread_id TEXT NOT NULL, card_id TEXT NOT NULL, run_id TEXT NOT NULL,
      at INTEGER NOT NULL, entry TEXT NOT NULL)`)
    db.exec('CREATE INDEX IF NOT EXISTS act_journal_key ON act_journal (client_thread_id, card_id, id)')
    db.exec('CREATE INDEX IF NOT EXISTS act_journal_run ON act_journal (run_id, client_thread_id, card_id, id)')
    db.exec('CREATE INDEX IF NOT EXISTS act_journal_card ON act_journal (card_id, id)')
    db.exec('CREATE INDEX IF NOT EXISTS act_journal_at ON act_journal (at)')
  } catch (error) {
    try { db?.close() } catch { /* preserve original error */ }
    if (error instanceof TypeError || error?.code === 'PROCEDURE_JOURNAL_CORRUPT') throw error
    throw Object.assign(new Error('Journal database could not be opened; it was not reset', { cause: error }), { code: 'PROCEDURE_JOURNAL_CORRUPT' })
  }
  const q = {
    insert: db.prepare('INSERT INTO act_journal (client_thread_id, card_id, run_id, at, entry) VALUES (?, ?, ?, ?, ?)'),
    lastRunId: db.prepare('SELECT run_id FROM act_journal WHERE client_thread_id = ? AND card_id = ? ORDER BY id DESC LIMIT 1'),
    lastOnCard: db.prepare('SELECT run_id, client_thread_id FROM act_journal WHERE card_id = ? ORDER BY id DESC LIMIT 1'),
    byRun: db.prepare('SELECT entry FROM act_journal WHERE run_id = ? AND client_thread_id = ? AND card_id = ? ORDER BY id'),
    runs: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? GROUP BY run_id, client_thread_id, card_id ORDER BY last DESC LIMIT ?`),
    runsFor: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? AND client_thread_id = ? AND card_id = ? GROUP BY run_id ORDER BY last DESC LIMIT ?`),
    runsByThread: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? AND client_thread_id = ? GROUP BY run_id, card_id ORDER BY last DESC LIMIT ?`),
    runsByCard: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? AND card_id = ? GROUP BY run_id, client_thread_id ORDER BY last DESC LIMIT ?`),
    head: db.prepare('SELECT entry FROM act_journal WHERE run_id = ? AND client_thread_id = ? AND card_id = ? ORDER BY id LIMIT 6'),
    prune: db.prepare('DELETE FROM act_journal WHERE at < ?'),
    forget: db.prepare('DELETE FROM act_journal WHERE client_thread_id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM act_journal'),
  }
  const parse = row => { try { const e = stripUnsafeKeys(JSON.parse(row.entry)); return isRecord(e) ? e : null } catch { return null } }
  const cutoff = (t = safeNow()) => (typeof t === 'number' && Number.isFinite(t) ? t : safeNow()) - keepDays * DAY_MS
  let writes = 0
  const prune = (t = safeNow()) => Number(q.prune.run(cutoff(t)).changes || 0)
  prune()
  const summarize = row => {
    const head = q.head.all(row.run_id, row.client_thread_id, row.card_id).map(parse).filter(Boolean)
    const first = head[0] || {}
    const labels = []
    for (const entry of head) { const label = entry.expectedTarget?.label; if (typeof label === 'string' && label && !labels.includes(label) && labels.length < 4) labels.push(label) }
    return { runId: row.run_id, clientThreadId: row.client_thread_id, cardId: row.card_id, startedAt: Number(row.started), endedAt: Number(row.ended),
      stepCount: Number(row.n), host: host(first.pageUrl), title: typeof first.pageTitle === 'string' ? first.pageTitle : '', labels }
  }
  return {
    record(clientThreadId, cardId, entry) {
      if (!idOk(clientThreadId) || !idOk(cardId) || !isRecord(entry)) return
      if (authOpaqueOn() && (isAuthOpaqueUrl(entry.pageUrl) || isAuthOpaqueUrl(entry.url) || isAuthOpaqueUrl(entry.afterUrl))) return
      const runId = idOk(entry.runId) ? entry.runId : 'unknown'
      const at = typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : safeNow()
      let serialized
      try { serialized = JSON.stringify(journalSafeEntry(entry)) } catch { return }
      if (typeof serialized !== 'string' || Buffer.byteLength(serialized, 'utf8') > MAX_ENTRY_BYTES) return
      q.insert.run(clientThreadId, cardId, runId, at, serialized)
      if (++writes % PRUNE_EVERY === 0) prune()
    },
    /** The acts of the most recent run on this card in this thread, oldest first; [] when none. */
    lastRun(clientThreadId, cardId) {
      if (typeof clientThreadId !== 'string' || typeof cardId !== 'string' || !clientThreadId || !cardId) return []
      const row = q.lastRunId.get(clientThreadId, cardId)
      return row ? q.byRun.all(row.run_id, clientThreadId, cardId).map(parse).filter(Boolean) : []
    },
    /** The acts of one run on this card in this thread (the run a saved block or a listed row names). */
    run(clientThreadId, cardId, runId) {
      return typeof clientThreadId === 'string' && clientThreadId && typeof cardId === 'string' && cardId && typeof runId === 'string' && runId
        ? q.byRun.all(runId, clientThreadId, cardId).map(parse).filter(Boolean)
        : []
    },
    /** The most recent run on this card in any conversation (save later from a new conversation, after a restart). */
    lastRunOnCard(cardId) {
      if (typeof cardId !== 'string' || !cardId) return []
      const row = q.lastOnCard.get(cardId)
      return row ? q.byRun.all(row.run_id, row.client_thread_id, cardId).map(parse).filter(Boolean) : []
    },
    /** Runs within the retention window, newest first: { runId, clientThreadId, cardId, startedAt, endedAt, stepCount, host, title, labels }. */
    runs({ days = keepDays, clientThreadId = null, cardId = null, limit = MAX_RUNS_LISTED } = {}) {
      if (clientThreadId != null && typeof clientThreadId !== 'string') return []
      if (cardId != null && typeof cardId !== 'string') return []
      const rawDays = typeof days === 'number' ? days : Number(days)
      const windowDays = Number.isFinite(rawDays) && rawDays > 0 ? Math.max(1, Math.min(keepDays, rawDays)) : keepDays
      const rawLimit = typeof limit === 'number' ? limit : Number(limit)
      const cap = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.max(1, Math.min(MAX_RUNS_LISTED, Math.floor(rawLimit))) : MAX_RUNS_LISTED
      const since = safeNow() - windowDays * DAY_MS
      const rows = clientThreadId && cardId ? q.runsFor.all(since, clientThreadId, cardId, cap)
        : clientThreadId ? q.runsByThread.all(since, clientThreadId, cap)
        : cardId ? q.runsByCard.all(since, cardId, cap)
        : q.runs.all(since, cap)
      return rows.map(summarize)
    },
    forgetThread: clientThreadId => (typeof clientThreadId === 'string' && clientThreadId ? Number(q.forget.run(clientThreadId).changes || 0) : 0),
    prune,
    size: () => Number(q.count.get().n),
    close: () => db.close(),
  }
}
