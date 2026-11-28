// Round g2: the act journal on disk (owner 2026-11-29: "메모리 헤비는 좀... 차라리 미리 디스크 저장해놓는게?").
// Same interface as the in-memory journal (record, lastRun) plus run(), lastRunOnCard(), runs(), forgetThread(), prune().
// One SQLite file next to the workflow store; nothing is kept in memory, so a run can be saved as a procedure after a restart.
// Retention: rows older than JOURNAL_RETENTION_DAYS go on open and every PRUNE_EVERY writes; a forgotten conversation takes its rows with it.
// Values: the tool service records a fill text only for a display-safe field. journalSafeEntry() checks again before every write, with the
// procedure draft's own rule (fieldDisplaySafe and not role password) plus a sensitive page region: otherwise the typed text, a
// target-value postcondition (usually the same text) and the target's value are dropped, so a password never reaches the disk.
// Not covered: page and navigation addresses are written as they are, query string included (no address redaction helper exists yet).
import { DatabaseSync } from 'node:sqlite'
import { fieldDisplaySafe } from './egdesk-browser-reflex.mjs'

export const JOURNAL_RETENTION_DAYS = 14
const DAY_MS = 24 * 60 * 60 * 1000
const PRUNE_EVERY = 100
const MAX_RUNS_LISTED = 50
const host = url => { try { return new URL(url).host } catch { return '' } }
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The entry as it may be written: values only for a field that is safe to show. */
export function journalSafeEntry(entry) {
  if (!isRecord(entry)) return entry
  const target = isRecord(entry.expectedTarget) ? entry.expectedTarget : {}
  const label = (typeof target.label === 'string' && target.label.trim()) || (typeof target.role === 'string' && target.role) || 'field'
  const safe = fieldDisplaySafe({ displayValueSafe: entry.displaySafe === true, label }) && target.role !== 'password' && entry.facts?.sensitiveRegion !== true
  if (safe) return entry
  const out = { ...entry }
  delete out.text
  if (isRecord(out.postcondition) && out.postcondition.kind === 'target-value') out.postcondition = { kind: 'target-value' }
  if (isRecord(out.expectedTarget) && 'value' in out.expectedTarget) out.expectedTarget = { ...out.expectedTarget, value: '' }
  return out
}

export function openDiskActJournal({ filename, now = Date.now, retentionDays = JOURNAL_RETENTION_DAYS } = {}) {
  if (typeof filename !== 'string' || !filename) throw new TypeError('A journal file is required')
  const db = new DatabaseSync(filename)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec(`CREATE TABLE IF NOT EXISTS act_journal (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_thread_id TEXT NOT NULL, card_id TEXT NOT NULL, run_id TEXT NOT NULL,
    at INTEGER NOT NULL, entry TEXT NOT NULL)`)
  db.exec('CREATE INDEX IF NOT EXISTS act_journal_key ON act_journal (client_thread_id, card_id, id)')
  db.exec('CREATE INDEX IF NOT EXISTS act_journal_run ON act_journal (run_id, client_thread_id, card_id, id)')
  db.exec('CREATE INDEX IF NOT EXISTS act_journal_card ON act_journal (card_id, id)')
  db.exec('CREATE INDEX IF NOT EXISTS act_journal_at ON act_journal (at)')
  const q = {
    insert: db.prepare('INSERT INTO act_journal (client_thread_id, card_id, run_id, at, entry) VALUES (?, ?, ?, ?, ?)'),
    lastRunId: db.prepare('SELECT run_id FROM act_journal WHERE client_thread_id = ? AND card_id = ? ORDER BY id DESC LIMIT 1'),
    lastOnCard: db.prepare('SELECT run_id, client_thread_id FROM act_journal WHERE card_id = ? ORDER BY id DESC LIMIT 1'),
    byRun: db.prepare('SELECT entry FROM act_journal WHERE run_id = ? AND client_thread_id = ? AND card_id = ? ORDER BY id'),
    runs: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? GROUP BY run_id, client_thread_id, card_id ORDER BY last DESC LIMIT ?`),
    runsFor: db.prepare(`SELECT run_id, client_thread_id, card_id, MIN(at) AS started, MAX(at) AS ended, COUNT(*) AS n, MAX(id) AS last
      FROM act_journal WHERE at >= ? AND client_thread_id = ? AND card_id = ? GROUP BY run_id ORDER BY last DESC LIMIT ?`),
    head: db.prepare('SELECT entry FROM act_journal WHERE run_id = ? AND client_thread_id = ? AND card_id = ? ORDER BY id LIMIT 6'),
    prune: db.prepare('DELETE FROM act_journal WHERE at < ?'),
    forget: db.prepare('DELETE FROM act_journal WHERE client_thread_id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM act_journal'),
  }
  const parse = row => { try { const e = JSON.parse(row.entry); return e && typeof e === 'object' ? e : null } catch { return null } }
  const cutoff = (t = now()) => t - retentionDays * DAY_MS
  let writes = 0
  const prune = (t = now()) => Number(q.prune.run(cutoff(t)).changes || 0)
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
      if (typeof clientThreadId !== 'string' || typeof cardId !== 'string' || !entry || typeof entry !== 'object') return
      const runId = typeof entry.runId === 'string' && entry.runId ? entry.runId : 'unknown'
      const at = Number.isFinite(entry.at) ? entry.at : now()
      q.insert.run(clientThreadId, cardId, runId, at, JSON.stringify(journalSafeEntry(entry)))
      if (++writes % PRUNE_EVERY === 0) prune()
    },
    /** The acts of the most recent run on this card in this thread, oldest first; [] when none. */
    lastRun(clientThreadId, cardId) {
      const row = q.lastRunId.get(clientThreadId, cardId)
      return row ? q.byRun.all(row.run_id, clientThreadId, cardId).map(parse).filter(Boolean) : []
    },
    /** The acts of one run on this card in this thread (the run a saved block or a listed row names). */
    run(clientThreadId, cardId, runId) {
      return typeof runId === 'string' && runId ? q.byRun.all(runId, clientThreadId, cardId).map(parse).filter(Boolean) : []
    },
    /** The most recent run on this card in any conversation (save later from a new conversation, after a restart). */
    lastRunOnCard(cardId) {
      const row = q.lastOnCard.get(cardId)
      return row ? q.byRun.all(row.run_id, row.client_thread_id, cardId).map(parse).filter(Boolean) : []
    },
    /** Runs within the retention window, newest first: { runId, clientThreadId, cardId, startedAt, endedAt, stepCount, host, title, labels }. */
    runs({ days = retentionDays, clientThreadId = null, cardId = null, limit = MAX_RUNS_LISTED } = {}) {
      const since = now() - Math.max(1, Math.min(retentionDays, Number(days) || retentionDays)) * DAY_MS
      const cap = Math.max(1, Math.min(MAX_RUNS_LISTED, Number(limit) || MAX_RUNS_LISTED))
      const rows = clientThreadId && cardId ? q.runsFor.all(since, clientThreadId, cardId, cap) : q.runs.all(since, cap)
      return rows.map(summarize)
    },
    forgetThread: clientThreadId => (typeof clientThreadId === 'string' && clientThreadId ? Number(q.forget.run(clientThreadId).changes || 0) : 0),
    prune,
    size: () => Number(q.count.get().n),
    close: () => db.close(),
  }
}
