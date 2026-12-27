import { randomBytes } from 'node:crypto'
import { draftFromJournal, normalizeProcedure, procedureSummary } from './egdesk-browser-procedure.mjs'
import { applyRun, clearedStale, draftIsUnsafe, evaluateShortcutSuggestion, isBetterSuggestion, metaAfterAccept, metaAfterEdit, metaForProcedure, preserveBaseSafetyGates, procedureAutoOn, publicAutoMeta,
  publicAutoSummary, readAutoMeta, staysOnSite } from './egdesk-browser-procedure-auto-store.mjs'

// Round g (L59): saved Browser procedures. Records of kind 'browser_procedure' in the workflow store, key = id.
export const PROCEDURE_KIND = 'browser_procedure'
export const MAX_PROCEDURES = 200

/**
 * createProcedureService({ store, journal, now })
 *   list() -> [summary] newest first      get(id) -> procedure | null
 *   save(raw) -> { ok, procedure } | { ok: false, errors }          a new id; createdAt = updatedAt = now
 *   update(id, raw, { expectedRevision?, expectedUpdatedAt? }?) -> { ok, procedure } | { ok: false, errors } | { ok: false, notFound: true }
 *     With auto on, a stale edit returns { ok: false, procedureChanged: true, procedure } with the current public auto view.
 *   remove(id) -> boolean
 *   captureDraft({ clientThreadId, cardId, runId?, name? }) -> draft | null (no act in that run); not saved
 *     round g2: runId names exactly that run; without it, the newest run on this card in this conversation, and when this conversation
 *     has none, the newest run on that card in any conversation (the disk journal keeps runs across restarts, 14 days)
 *   saveCaptured({ clientThreadId, cardId, runId?, name? }) -> save result, or { ok: false, empty: true }
 *   recentRuns({ days?, clientThreadId?, cardId? }) -> [{ runId, clientThreadId, cardId, startedAt, endedAt, stepCount, host, title, labels }]
 *
 * Flag EGDESK_BROWSER_PROCEDURE_AUTO (auto(), default off): the numbers beside a procedure. Off, no run is counted, no idea is made or taken, and everything above is as before.
 *   listWithAuto() -> [{ ...summary, auto }]      getAutoMeta(id) -> auto | null (no such procedure)
 *   recordRun({ id, status, done, stepId?, code?, elapsedMs, isResume? }) -> auto | null (off, or no such procedure)
 *   proposeShortcut({ id, clientThreadId, cardId, runId, candidateMs, candidate? }) -> { ok }   candidate: a draft; without it, the acts of exactly that run. The procedure is not changed.
 *   acceptSuggestion(id, suggestionId?) -> { ok, procedure, auto } | { ok: false, noSuggestion | suggestionChanged | notFound | errors }
 *   dismissSuggestion(id, suggestionId?) -> { ok, auto } | { ok: false, suggestionChanged | notFound }
 *   clearStale(id) -> { ok, auto } | { ok: false, notFound }
 *   forgetThread(clientThreadId) -> how many waiting ideas of a deleted conversation went      keepsSuggestion() -> whether there is any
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
  const { store, journal, now: rawNow = Date.now, newId = () => `proc-${randomBytes(8).toString('hex')}`, auto = () => procedureAutoOn() } = options && typeof options === 'object' ? options : {}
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
  const autoOn = () => { try { return Boolean(store.procedureAuto) && auto() === true } catch { return false } }
  const together = work => (typeof store.transaction === 'function' ? store.transaction(work) : work())
  const metaOf = (procedure, row = store.procedureAuto?.get(procedure.id)) => metaForProcedure(readAutoMeta(row?.json ?? null), procedure)
  const autoView = procedure => publicAutoMeta(metaOf(procedure))
  const keepMeta = (id, meta) => store.procedureAuto.upsert(id, JSON.stringify(meta), Math.round(now()))
  // An edit without checks must also invalidate an older timestamp, even in the same millisecond.
  const nextTimestamp = current => {
    const at = now()
    const clock = Number.isSafeInteger(at) && at >= 0 ? at : Date.now()
    return Number.isSafeInteger(current?.updatedAt) ? Math.max(clock, current.updatedAt + 1) : clock
  }
  // Normalization omits an out-of-range revision. Never let that turn a newer version back into the first.
  const versionError = (procedure, revision) => {
    if ((procedure.revision ?? 1) !== revision) return { ok: false, errors: ['procedure revision limit reached'] }
    if (!Number.isSafeInteger(procedure.updatedAt)) return { ok: false, errors: ['procedure timestamp limit reached'] }
    return null
  }
  const edit = (id, raw, { autoEnabled, expectedRevision, expectedUpdatedAt }) => {
    const current = get(id)
    if (!current) return { ok: false, notFound: true }
    const previous = current.revision ?? 1
    if ((expectedRevision !== undefined && expectedRevision !== previous) ||
        (expectedUpdatedAt !== undefined && expectedUpdatedAt !== current.updatedAt)) {
      return { ok: false, procedureChanged: true, procedure: { ...current, auto: autoView(current) } }
    }
    const at = autoEnabled ? nextTimestamp(current) : now()
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    // A guarded edit advances both versions. Older callers can keep or advance the revision.
    let revision = base.revision
    if (autoEnabled) {
      if (expectedRevision !== undefined || expectedUpdatedAt !== undefined) revision = previous + 1
      else if (!Number.isInteger(revision) || revision < previous) revision = previous
    }
    const parsed = normalizeProcedure({ ...base, id, createdAt: current.createdAt, updatedAt: at, revision }, { now: at })
    if (!parsed.ok) return parsed
    const error = autoEnabled && versionError(parsed.procedure, revision)
    if (error) return error
    const write = () => {
      store.records.replace(PROCEDURE_KIND, id, JSON.stringify(parsed.procedure))
      const row = autoEnabled ? store.procedureAuto.get(id) : null
      if (row) keepMeta(id, metaAfterEdit(readAutoMeta(row.json), current, parsed.procedure))
      return parsed
    }
    return autoEnabled ? write() : together(write)
  }
  // Read and check the pending suggestion in the same transaction as the decision.
  const withCurrent = (id, suggestionId, work) => together(() => {
    const procedure = get(id)
    if (!procedure) return { ok: false, notFound: true }
    const meta = metaOf(procedure)
    if (suggestionId !== undefined && meta.suggestion?.id !== suggestionId) return { ok: false, suggestionChanged: true }
    return work(procedure, meta)
  })
  const changeMeta = (id, change, suggestionId) => withCurrent(id, suggestionId, (procedure, meta) => {
    const next = change(meta, procedure)
    if (next && next !== meta) keepMeta(id, next)
    return { ok: true, auto: publicAutoMeta(next ?? meta) }
  })
  return {
    list: () => all().map(procedureSummary).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)),
    get,
    save,
    update(id, raw, options) {
      if (!autoOn()) return edit(id, raw, { autoEnabled: false })
      const { expectedRevision, expectedUpdatedAt } = options ?? {}
      if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) return { ok: false, errors: ['expectedRevision must be a positive integer'] }
      if (expectedUpdatedAt !== undefined && (!Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0)) return { ok: false, errors: ['expectedUpdatedAt must be a time in ms'] }
      return together(() => edit(id, raw, { autoEnabled: true, expectedRevision, expectedUpdatedAt }))
    },
    remove: id => typeof id === 'string' && id.length > 0 && together(() => {
      const removed = store.records.remove(PROCEDURE_KIND, id)
      if (removed) store.procedureAuto?.remove(id)
      return removed
    }),
    captureDraft,
    recentRuns: (opts = {}) => (typeof journal?.runs === 'function' ? journal.runs(opts && typeof opts === 'object' ? opts : {}) : []),
    saveCaptured(args) {
      const draft = captureDraft(args)
      return draft ? save(draft) : { ok: false, empty: true }
    },
    listWithAuto() {
      const rows = new Map((store.procedureAuto?.list() ?? []).map(row => [row.procedureId, row]))
      return all().map(p => ({ ...procedureSummary(p), auto: publicAutoSummary(metaOf(p, rows.get(p.id) ?? null)) })).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    },
    getAutoMeta(id) { const procedure = get(id); return procedure ? autoView(procedure) : null },
    recordRun({ id, ...run } = {}) {
      if (!autoOn()) return null
      return changeMeta(id, (meta, procedure) => applyRun(meta, run, { now: now(), stepIds: procedure.steps.map(step => step.id) }).meta).auto ?? null
    },
    proposeShortcut({ id, clientThreadId = null, cardId = null, runId = null, candidateMs = null, candidate = null } = {}) {
      if (!autoOn()) return { ok: false }
      const draft = candidate ?? (clientThreadId && cardId && runId ? captureDraft({ clientThreadId, cardId, runId }) : null)
      let made = false
      if (draft) changeMeta(id, (meta, base) => {
        const suggestion = evaluateShortcutSuggestion({ base, baseMeta: meta, candidate: draft, candidateMs, now: now(), sourceClientThreadId: clientThreadId })
        made = Boolean(suggestion) && isBetterSuggestion(suggestion, meta.suggestion)
        return made ? { ...meta, suggestion } : null
      })
      return { ok: made }
    },
    acceptSuggestion: (id, suggestionId) => withCurrent(id, suggestionId, (current, meta) => {
      const waiting = autoOn() ? meta.suggestion : null
      const draft = waiting && Array.isArray(waiting.draft.steps) && waiting.draft.steps.every(step => step && typeof step === 'object') ? preserveBaseSafetyGates(current, waiting.draft) : null
      const at = nextTimestamp(current), revision = (current.revision ?? 1) + 1
      const parsed = draft ? normalizeProcedure({ ...draft, id, name: current.name, createdAt: current.createdAt, updatedAt: at, revision, source: current.source }, { now: at }) : null
      if (!parsed?.ok || !staysOnSite(current, parsed.procedure) || draftIsUnsafe({ ...parsed.procedure, id: null, source: null })) return { ok: false, noSuggestion: true }
      const error = versionError(parsed.procedure, revision)
      if (error) return error
      const next = metaAfterAccept(meta)
      store.records.replace(PROCEDURE_KIND, id, JSON.stringify(parsed.procedure))
      keepMeta(id, next)
      return { ok: true, procedure: parsed.procedure, auto: publicAutoMeta(next) }
    }),
    dismissSuggestion: (id, suggestionId) => changeMeta(id, meta => (meta.suggestion ? { ...meta, suggestion: null } : null), suggestionId),
    clearStale: id => changeMeta(id, meta => (Object.keys(meta.stepStreaks).length ? clearedStale(meta) : null)),
    /** Whether any idea waits for the person's word: one kept while the switch was on goes with its conversation also after it was turned off. */
    keepsSuggestion() { try { return (store.procedureAuto?.list() ?? []).some(row => readAutoMeta(row.json).suggestion !== null) } catch { return false } },
    forgetThread(clientThreadId) {
      if (typeof clientThreadId !== 'string' || !clientThreadId || !store.procedureAuto) return 0
      return together(() => {
        let gone = 0
        for (const row of store.procedureAuto.list()) {
          const meta = readAutoMeta(row.json)
          if (meta.suggestion?.sourceClientThreadId !== clientThreadId) continue
          store.procedureAuto.upsert(row.procedureId, JSON.stringify({ ...meta, suggestion: null }), row.updatedAt)
          gone += 1
        }
        return gone
      })
    },
  }
}
