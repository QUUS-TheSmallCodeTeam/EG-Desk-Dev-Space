import { randomBytes } from 'node:crypto'
import { draftFromJournal, normalizeProcedure, procedureSummary } from './egdesk-browser-procedure.mjs'

// Round g (L59): saved Browser procedures. Records of kind 'browser_procedure' in the workflow store, key = id.
export const PROCEDURE_KIND = 'browser_procedure'
export const MAX_PROCEDURES = 200

/**
 * createProcedureService({ store, journal, now })
 *   list() -> [summary] newest first      get(id) -> procedure | null
 *   save(raw) -> { ok, procedure } | { ok: false, errors }          a new id; createdAt = updatedAt = now
 *   update(id, raw) -> { ok, procedure } | { ok: false, errors } | { ok: false, notFound: true }   keeps id and createdAt
 *   remove(id) -> boolean
 *   captureDraft({ clientThreadId, cardId, runId?, name? }) -> draft | null (no act in that run); not saved
 *     round g2: runId names exactly that run; without it, the newest run on this card in this conversation, and when this conversation
 *     has none, the newest run on that card in any conversation (the disk journal keeps runs across restarts, 14 days)
 *   saveCaptured({ clientThreadId, cardId, runId?, name? }) -> save result, or { ok: false, empty: true }
 *   recentRuns({ days?, clientThreadId?, cardId? }) -> [{ runId, clientThreadId, cardId, startedAt, endedAt, stepCount, host, title, labels }]
 */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
function stripUnsafeKeys(value, depth = 0) {
  if (depth > 32) return null
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => stripUnsafeKeys(item, depth + 1))
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    out[key] = stripUnsafeKeys(value[key], depth + 1)
  }
  return out
}

export function createProcedureService(options) {
  const { store, journal, now: rawNow = Date.now, newId = () => `proc-${randomBytes(8).toString('hex')}` } = options && typeof options === 'object' ? options : {}
  if (!store?.records) throw new TypeError('A workflow store is required')
  const now = () => {
    try {
      const t = typeof rawNow === 'function' ? Number(rawNow()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }
  const read = row => {
    try {
      const p = stripUnsafeKeys(JSON.parse(row?.json))
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null
      if (typeof p.id !== 'string' || typeof p.name !== 'string' || !Array.isArray(p.steps)) return null
      if (p.params !== undefined && (!Array.isArray(p.params) || p.params.some(param => !param || typeof param !== 'object'))) return null
      return p
    } catch { return null }
  }
  const all = () => store.records.list(PROCEDURE_KIND).map(read).filter(Boolean)
  const get = id => {
    if (typeof id !== 'string' || !id) return null
    const row = store.records.list(PROCEDURE_KIND).find(item => item.key === id)
    return row ? read(row) : null
  }
  const save = raw => {
    const at = now()
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const parsed = normalizeProcedure({ ...base, id: newId(), createdAt: at, updatedAt: at }, { now: at })
    if (!parsed.ok) return parsed
    if (store.records.count(PROCEDURE_KIND) >= MAX_PROCEDURES) return { ok: false, errors: [`at most ${MAX_PROCEDURES} procedures`] }
    store.records.insert(PROCEDURE_KIND, parsed.procedure.id, JSON.stringify(parsed.procedure))
    return parsed
  }
  const captureDraft = args => {
    const { clientThreadId, cardId, runId = null, name = null } = args && typeof args === 'object' ? args : {}
    let entries = runId ? journal?.run?.(clientThreadId, cardId, runId) ?? [] : journal?.lastRun?.(clientThreadId, cardId) ?? []
    if (!Array.isArray(entries)) entries = []
    if (!entries.length && !runId && typeof journal?.lastRunOnCard === 'function') {
      const onCard = journal.lastRunOnCard(cardId)
      entries = Array.isArray(onCard) ? onCard : []
    }
    const draft = draftFromJournal(entries, { now: now(), name, source: { clientThreadId, cardId } })
    return draft.steps.length ? draft : null
  }
  return {
    list: () => all().map(procedureSummary).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)),
    get,
    save,
    update(id, raw) {
      const current = get(id)
      if (!current) return { ok: false, notFound: true }
      const at = now()
      const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
      const parsed = normalizeProcedure({ ...base, id, createdAt: current.createdAt, updatedAt: at }, { now: at })
      if (!parsed.ok) return parsed
      store.records.replace(PROCEDURE_KIND, id, JSON.stringify(parsed.procedure))
      return parsed
    },
    remove: id => typeof id === 'string' && id.length > 0 && store.records.remove(PROCEDURE_KIND, id),
    captureDraft,
    recentRuns: (opts = {}) => (typeof journal?.runs === 'function' ? journal.runs(opts && typeof opts === 'object' ? opts : {}) : []),
    saveCaptured(args) {
      const draft = captureDraft(args)
      return draft ? save(draft) : { ok: false, empty: true }
    },
  }
}
