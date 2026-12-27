import { randomBytes } from 'node:crypto'
import { publicText } from './codex-chat-values.mjs'
import { isAuthOpaqueOrInvalidUrl } from './egdesk-auth-opaque.mjs'
import { confirmKindOf, normalizeProcedure, procedureFlagOn } from './egdesk-browser-procedure.mjs'
import { looksSecret } from './egdesk-secret-text.mjs'

// Saved Browser procedures that are used on their own (flag EGDESK_BROWSER_PROCEDURE_AUTO, default off, and only together with EGDESK_BROWSER_PROCEDURES): how each one's runs went, the
// mark on one that stopped working (stale), and a shorter way that was seen to work (suggestion). Pure: no I/O. The rows live beside the procedures (workflow store, procedureAuto);
// a procedure itself is never changed by any of it. Only the person's accept makes a suggestion the next version.
export const PROCEDURE_AUTO_FLAG = 'EGDESK_BROWSER_PROCEDURE_AUTO'
export const procedureAutoOn = (env = process.env) => env?.[PROCEDURE_AUTO_FLAG] === 'on' && procedureFlagOn(env)

export const STALE_FAIL_STREAK = 2 // the same step, this many runs in a row
export const RECENT_DURATION_CAP = 25 // the middle time is taken over the newest whole runs that worked
export const SHORTCUT_MIN_BASE_MS = 500 // under this, a difference in time says nothing
export const SHORTCUT_SPEEDUP_RATIO = 0.80
export const START_KEY = '_start' // the start page, before the first step
const MAX_STREAK = 1000
// A stop that is about a permission, a hidden page or a run that ended says nothing of the procedure.
export const NON_DRIFT_CODES = Object.freeze(new Set(['aborted', 'BROWSER_INTERACTION_NOT_GRANTED', 'BROWSER_CARD_OPAQUE', 'BROWSER_RUN_ENDED', 'BROWSER_CARD_NOT_SELECTED', 'BROWSER_BINDING_FORBIDDEN',
  'BROWSER_GRANT_REVOKED', 'BROWSER_LEASE_LOST', 'BROWSER_PERMISSION_DENIED', 'BROWSER_NAVIGATE_OUT_OF_SCOPE', 'BROWSER_ACTION_NEEDS_PERSON', 'BROWSER_OWNER_CHANGED', 'BROWSER_OWNER_REQUIRED', 'BROWSER_BINDING_STALE',
  'BROWSER_CALL_LIMIT', 'step_unknown']))
const NON_DRIFT_WORDS = /(?:PERMISSION|GRANT|LEASE|DENIED|REVOKED|FORBIDDEN|UNAUTH|DEMOT|ENDED|OPAQUE|OUT_OF_SCOPE)/i // the runner's own rule for a refused navigate
/** True for a run that stopped because the page is no longer what the procedure saved. */
export const isDriftFailure = run => run?.status === 'cannot_proceed' && !NON_DRIFT_CODES.has(run.code) && !NON_DRIFT_WORDS.test(String(run.code ?? ''))

const CODE = /^[A-Za-z][A-Za-z0-9_]{2,63}$/
const STEP_KEY = /^(?:_start|s\d+)$/
const SUGGESTION_ID = /^sug-[0-9a-f]{12}$/
const REASONS = ['fewer_steps', 'faster_verified']
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0)
const stamp = value => (Number.isFinite(value) && value >= 0 ? value : null)
const duration = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : null)
const codeOf = value => (typeof value === 'string' && CODE.test(value) ? value : 'TOOL_FAILED')

/** The middle of a list of numbers (two middles: their mean), or null. */
export function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1
  if (!sorted.length) return null
  return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2)
}

function readSuggestion(raw) {
  if (!record(raw) || raw.status !== 'pending' || !SUGGESTION_ID.test(raw.id ?? '') || !REASONS.includes(raw.reason) || !record(raw.draft) || !Array.isArray(raw.draft.steps)) return null
  return { id: raw.id, createdAt: stamp(raw.createdAt) ?? 0, baseUpdatedAt: stamp(raw.baseUpdatedAt) ?? 0, baseStepsCount: count(raw.baseStepsCount), candidateStepsCount: count(raw.candidateStepsCount),
    baseMedianMs: duration(raw.baseMedianMs), candidateMs: duration(raw.candidateMs), reason: raw.reason, status: 'pending', draft: raw.draft,
    sourceClientThreadId: typeof raw.sourceClientThreadId === 'string' && raw.sourceClientThreadId ? raw.sourceClientThreadId.slice(0, 160) : null }
}
/** What a row holds, or fresh numbers when there is no row or it cannot be read. */
export function readAutoMeta(json) {
  let raw = null
  try { raw = JSON.parse(json) } catch { /* no row, or a broken one */ }
  if (!record(raw)) raw = {}
  const stepStreaks = {}
  for (const [key, value] of Object.entries(record(raw.stepStreaks) ? raw.stepStreaks : {})) {
    const fails = Math.min(MAX_STREAK, count(value?.consecutiveFails))
    if (STEP_KEY.test(key) && fails) stepStreaks[key] = { consecutiveFails: fails, lastFailCode: codeOf(value.lastFailCode), lastFailAt: stamp(value.lastFailAt) }
  }
  return withStale({ successCount: count(raw.successCount), failCount: count(raw.failCount),
    recentDurationsMs: (Array.isArray(raw.recentDurationsMs) ? raw.recentDurationsMs : []).map(duration).filter(Boolean).slice(-RECENT_DURATION_CAP),
    lastRunAt: stamp(raw.lastRunAt), lastStatus: ['done', 'cannot_proceed'].includes(raw.lastStatus) ? raw.lastStatus : null,
    staleAt: stamp(raw.staleAt), staleReason: typeof raw.staleReason === 'string' ? codeOf(raw.staleReason) : null, stepStreaks, suggestion: readSuggestion(raw.suggestion) })
}
/** stale follows from the steps' own rows of failures; when none is left, its time and reason go too. */
function withStale(meta) {
  const staleSteps = Object.keys(meta.stepStreaks).filter(key => meta.stepStreaks[key].consecutiveFails >= STALE_FAIL_STREAK)
  return { ...meta, stale: staleSteps.length > 0, staleSteps, ...(staleSteps.length ? {} : { staleAt: null, staleReason: null }) }
}
const keepStreaks = (meta, keep) => withStale({ ...meta, stepStreaks: Object.fromEntries(Object.entries(meta.stepStreaks).filter(([key]) => keep(key))) })
export const clearedStale = meta => keepStreaks(meta, () => false)

/** The row beside the procedure as it is now: marks of steps that are gone, and an idea made for another version, do not count. */
export function metaForProcedure(meta, procedure) {
  const ids = new Set((procedure.steps ?? []).map(step => step.id))
  return { ...keepStreaks(meta, key => key === START_KEY || ids.has(key)), suggestion: meta.suggestion?.baseUpdatedAt === procedure.updatedAt ? meta.suggestion : null }
}
/** After an edit: a step that was removed or changed starts over; what did not change keeps its mark. */
export function metaAfterEdit(meta, before, after) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const stepOf = (procedure, id) => procedure.steps.find(step => step.id === id)
  return { ...keepStreaks(meta, key => (key === START_KEY ? before.start?.url === after.start?.url : Boolean(stepOf(after, key)) && same(stepOf(before, key), stepOf(after, key)))), suggestion: null }
}
export const metaAfterAccept = meta => ({ ...clearedStale(meta), recentDurationsMs: [], suggestion: null }) // the old way's times say nothing of the new one

/**
 * applyRun(meta, { status, done, stepId, code, elapsedMs, isResume }, { now, stepIds }) -> { meta, changed }
 * Only a run that finished, or one the page itself stopped, counts. A stop for the person (confirm, value, sign-in) or for a permission changes nothing.
 * isResume: a run continued from a step (after a confirmation): it counts, but its part time does not, and it says nothing of the start page.
 */
export function applyRun(meta, run, { now = Date.now(), stepIds = [] } = {}) {
  const worked = run?.status === 'done'
  if (!worked && !isDriftFailure(run)) return { meta, changed: false }
  const passed = new Set((Array.isArray(run.done) ? run.done : []).filter(id => STEP_KEY.test(id)))
  const failedAt = worked ? null
    : typeof run.stepId === 'string' && STEP_KEY.test(run.stepId) ? run.stepId
      : passed.size ? stepIds[Math.max(...[...passed].map(id => stepIds.indexOf(id))) + 1] ?? START_KEY : START_KEY
  if (run.isResume !== true && failedAt !== START_KEY) passed.add(START_KEY)
  const streaks = Object.fromEntries(Object.entries(meta.stepStreaks).filter(([key]) => !passed.has(key) && !(worked && run.isResume !== true)))
  const next = { ...meta, lastRunAt: now, lastStatus: run.status, stepStreaks: streaks }
  if (worked) {
    const elapsed = run.isResume === true ? null : duration(run.elapsedMs)
    return { meta: withStale({ ...next, successCount: meta.successCount + 1, recentDurationsMs: elapsed === null ? meta.recentDurationsMs : [...meta.recentDurationsMs, elapsed].slice(-RECENT_DURATION_CAP) }), changed: true }
  }
  const code = codeOf(run.code), fails = Math.min(MAX_STREAK, (meta.stepStreaks[failedAt]?.consecutiveFails ?? 0) + 1)
  streaks[failedAt] = { consecutiveFails: fails, lastFailCode: code, lastFailAt: now }
  const marks = fails >= STALE_FAIL_STREAK ? { staleAt: meta.staleSteps.includes(failedAt) ? meta.staleAt : now, staleReason: code } : {}
  return { meta: withStale({ ...next, ...marks, failCount: meta.failCount + 1 }), changed: true }
}

// ---- What a reader outside gets -----------------------------------------------------------------------------------------------------------------------------------------------------------
const numbersOf = meta => {
  const runCount = meta.successCount + meta.failCount
  return { runCount, successCount: meta.successCount, failCount: meta.failCount, successRate: runCount ? Math.round((meta.successCount / runCount) * 100) : null, medianMs: medianOf(meta.recentDurationsMs), lastRunAt: meta.lastRunAt }
}
/** The whole view of one procedure. The conversation an idea came from stays inside. */
export function publicAutoMeta(meta) {
  let suggestion = null
  if (meta.suggestion) { const { sourceClientThreadId, ...shown } = meta.suggestion; suggestion = structuredClone(shown) }
  return { ...numbersOf(meta), lastStatus: meta.lastStatus, stale: meta.stale, staleAt: meta.staleAt, staleReason: meta.staleReason, staleSteps: [...meta.staleSteps], stepStreaks: structuredClone(meta.stepStreaks), suggestion }
}
/** The view for a list: no draft. */
export function publicAutoSummary(meta) {
  const s = meta.suggestion
  return { ...numbersOf(meta), stale: meta.stale, staleSteps: [...meta.staleSteps], staleReason: meta.staleReason, hasPendingSuggestion: Boolean(s),
    suggestionPreview: s ? { id: s.id, baseStepsCount: s.baseStepsCount, candidateStepsCount: s.candidateStepsCount, baseMedianMs: s.baseMedianMs, candidateMs: s.candidateMs, reason: s.reason, createdAt: s.createdAt } : null }
}

// ---- A shorter way ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const words = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
const sameControl = (a, b) => a.op === b.op && words(a.target?.label) !== '' && words(a.target?.label) === words(b.target?.label)
/**
 * preserveBaseSafetyGates(base, candidate) -> candidate with the base's own stops, or null
 * A step the base asks the person about (confirm), or leaves to the person (person), keeps that in the candidate: the same act on the same name, or the same kind of press under another
 * name. A candidate that has no such step at all does not do what the base does: null.
 */
export function preserveBaseSafetyGates(base, candidate) {
  const gates = base.steps.filter(step => step.confirm), persons = base.steps.filter(step => step.person === true)
  const steps = candidate.steps.map(step => {
    const kind = ['click', 'press'].includes(step.op) ? confirmKindOf(step.target) : null
    const confirm = gates.find(gate => sameControl(gate, step))?.confirm ?? step.confirm ?? (gates.some(gate => gate.confirm === kind) ? kind : null)
    return { ...step, ...(confirm ? { confirm } : {}), ...(persons.some(own => sameControl(own, step)) ? { person: true } : {}) }
  })
  return gates.every(gate => steps.some(step => step.confirm && (sameControl(gate, step) || step.confirm === gate.confirm))) ? { ...candidate, steps } : null
}

/** True when any text of a draft looks like a secret, or any address in it is a sign-in page or not a public one. */
export function draftIsUnsafe(draft) {
  const addresses = [draft.start?.url, ...draft.steps.flatMap(step => [step.url, step.target?.href, step.expect?.kind === 'url' ? step.expect.value : null])].filter(value => typeof value === 'string')
  if (addresses.some(value => isAuthOpaqueOrInvalidUrl(value))) return true
  const unsafe = value => typeof value === 'string' ? looksSecret(value) || value.includes('[REDACTED') || publicText(value, Infinity) !== value || (/^\s*(?:view-source:)?https?:\/\//i.test(value) && isAuthOpaqueOrInvalidUrl(value))
    : value !== null && typeof value === 'object' && Object.values(value).some(unsafe)
  return unsafe(draft)
}

/** The site of a web page: scheme, host and port together ('https://erp.example'). '' for anything that is no http(s) address, so a page is only on the same site as itself when both have one. */
export const siteOf = url => { try { const own = new URL(url); return own.protocol === 'https:' || own.protocol === 'http:' ? own.origin : '' } catch { return '' } }
const opensPlain = procedure => procedure.steps.some(step => siteOf(step.url).startsWith('http:'))
/** True when a draft begins on the base's own site and nowhere on its way opens a page over a plain connection that the base, over a secure one, does not. */
export function staysOnSite(base, draft) {
  const site = siteOf(base.start?.url)
  return site !== '' && siteOf(draft.start?.url) === site && (site.startsWith('http:') || opensPlain(base) || !opensPlain(draft))
}
/** The acts of a run begin with the move to the start page: that is where the draft starts, not a step of it. */
function fromItsStartPage(candidate) {
  let { start, steps } = candidate
  while (steps.length > 1 && steps[0]?.op === 'navigate') { start = { url: steps[0].url }; steps = steps.slice(1) }
  return { ...candidate, start, steps: steps.map((step, index) => ({ ...step, id: `s${index + 1}` })) }
}
const wayOf = procedure => JSON.stringify(procedure.steps.map(step => [step.op, words(step.target?.label), step.url ?? null, step.key ?? null]))

/**
 * evaluateShortcutSuggestion({ base, baseMeta, candidate, candidateMs, now, sourceClientThreadId, newId }) -> suggestion | null
 * candidate: the draft of a run that was checked to have reached its goal. It is worth a suggestion when it has fewer steps, or takes at most 80% of the middle time in no more steps,
 * or is another way (no longer) while the base is stale. Same site only (staysOnSite); the base's stops stay; one secret or sign-in address in it and there is none.
 */
export function evaluateShortcutSuggestion({ base, baseMeta, candidate, candidateMs = null, now = Date.now(), sourceClientThreadId = null, newId = () => `sug-${randomBytes(6).toString('hex')}` }) {
  if (!record(candidate) || !Array.isArray(candidate.steps) || !candidate.steps.length || !candidate.steps.every(record) || !record(candidate.start)) return null
  const own = fromItsStartPage(candidate)
  if (!staysOnSite(base, own)) return null
  const gated = preserveBaseSafetyGates(base, own)
  if (!gated) return null
  // The person's own defaults stay; what this one run happened to type for the same value does not replace them.
  const saved = new Map((base.params ?? []).map(param => [param.name, param]))
  const params = (Array.isArray(gated.params) ? gated.params : []).map(param => (saved.has(param?.name) ? { ...param, default: saved.get(param.name).default, sensitive: param.sensitive === true || saved.get(param.name).sensitive } : param))
  const { id: _id, source: _source, revision: _revision, ...plain } = gated
  const parsed = normalizeProcedure({ ...plain, params, name: base.name }, { now })
  if (!parsed.ok || draftIsUnsafe(parsed.procedure)) return null
  const draft = parsed.procedure, steps = draft.steps.length, baseSteps = base.steps.length
  const baseMedianMs = medianOf(baseMeta.recentDurationsMs), ms = duration(candidateMs)
  const reason = steps < baseSteps ? 'fewer_steps'
    : steps > baseSteps ? null
      : baseMedianMs !== null && baseMedianMs >= SHORTCUT_MIN_BASE_MS && ms !== null && ms <= Math.round(baseMedianMs * SHORTCUT_SPEEDUP_RATIO) ? 'faster_verified'
        : baseMeta.stale && wayOf(draft) !== wayOf(base) ? 'fewer_steps' : null
  if (!reason) return null
  return { id: newId(), createdAt: now, baseUpdatedAt: base.updatedAt, baseStepsCount: baseSteps, candidateStepsCount: steps, baseMedianMs, candidateMs: ms, reason, status: 'pending', draft,
    sourceClientThreadId: typeof sourceClientThreadId === 'string' && sourceClientThreadId ? sourceClientThreadId.slice(0, 160) : null }
}
/** Which of two waiting ideas stays: the one with fewer steps, then the quicker one. */
export const isBetterSuggestion = (next, waiting) => !waiting || next.candidateStepsCount < waiting.candidateStepsCount
  || (next.candidateStepsCount === waiting.candidateStepsCount && (next.candidateMs ?? Infinity) < (waiting.candidateMs ?? Infinity))
