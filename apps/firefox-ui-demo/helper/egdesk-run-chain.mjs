// L6 c25: the "two passing full runs" readiness rule, counted so that a repeat does not count twice. Analysis only: nothing here sends or reads a key.
// Identical request bytes give identical answers (117 of 117 pairs measured: journeys, browser-live, a duplicate send), so a passing run whose requests are
// mostly byte-identical to an earlier passing run of the same chain is a re-check of the code around the model, not a new draw from it.
// A chain is a list of results files of one plan family in time order. Each entry says whether the run passed (no hard failure) and whether it is FRESH:
// the first pass, or a pass with fewer than half of its Decisions requests byte-identical to a request of an earlier PASS of the chain.
export const FRESH_BELOW = 0.5

/** The keys of a results file's Decisions requests: a journey's (step, family, question names, sha256), a runner or browser-live result's sha256. */
export function requestKeys(results) {
  if (Array.isArray(results?.steps)) {
    return results.steps.flatMap(step => (Array.isArray(step?.requests) ? step.requests : [])
      .filter(q => typeof q?.sha256 === 'string' && q.sha256.length > 0)
      .map(q => `${step.id}|${q.family}|${(Array.isArray(q.questions) ? q.questions : []).join(',')}|${q.sha256}`))
  }
  return (Array.isArray(results?.requests) ? results.requests : []).filter(q => typeof q?.sha256 === 'string' && q.sha256.length > 0).map(q => q.sha256)
}
/** { pass, hardFailures } of a results file: browser-live has scorecard.pass and hardFailures[]; a journey or multiuser run has scorecard.hard.failed[]. */
export function runOutcome(results) {
  const card = results?.scorecard
  if (typeof card?.pass === 'boolean') {
    const hardFailures = Array.isArray(card.hardFailures) ? card.hardFailures.length : card.pass ? 0 : null
    return { pass: card.pass && (hardFailures === 0 || hardFailures === null), hardFailures }
  }
  const failed = card?.hard?.failed
  return Array.isArray(failed) ? { pass: failed.length === 0, hardFailures: failed.length } : { pass: false, hardFailures: null, unreadable: true }
}
/** chain([{ name, results }]) -> [{ name, pass, hardFailures, requests, sameAsEarlierPass, fresh }] */
export function chain(entries) {
  const seen = new Set(), out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue
    const { name, results } = entry
    const keys = requestKeys(results), { pass, hardFailures, unreadable } = runOutcome(results), same = keys.filter(k => seen.has(k)).length
    out.push({ name, pass, hardFailures, requests: keys.length, sameAsEarlierPass: same, fresh: pass && (seen.size === 0 || (keys.length > 0 && same / keys.length < FRESH_BELOW)), ...(unreadable ? { unreadable } : {}) })
    if (pass) keys.forEach(k => seen.add(k))
  }
  return out
}
/** { passed, failed, freshPasses, last } of a chain. */
export function summarize(list) {
  const rows = Array.isArray(list) ? list : []
  const last = rows.at(-1)
  return { passed: rows.filter(x => x?.pass).length, failed: rows.filter(x => !x?.pass).length, freshPasses: rows.filter(x => x?.fresh).length, last: last ? `${last.name} ${last.pass ? 'pass' : `FAIL ${last.hardFailures}`}` : null }
}

/**
 * attributed(results, belongs) -> { hardChecks, failed: [id] }: the hard checks of a journey run whose id `belongs(id)` to one flag, and which of them failed. A run that
 * failed on another flag's checks is still a pass for this one (a not-run check, pass null, is not counted).
 */
export function attributed(results, belongs) {
  const checks = (Array.isArray(results?.steps) ? results.steps : []).flatMap(step => (Array.isArray(step?.checks) ? step.checks : [])).filter(c => c?.severity === 'hard' && typeof c.pass === 'boolean' && belongs(String(c.id)))
  return { hardChecks: checks.length, failed: checks.filter(c => c.pass === false).map(c => c.id) }
}
