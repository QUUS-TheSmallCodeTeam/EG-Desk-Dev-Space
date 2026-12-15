import { seedRefusal } from './egdesk-scenario-seed-guard.mjs'
import { DECISIONS_ENDPOINT } from './egdesk-decision-client.mjs'
import { RUNS, buildPlan, scorePlan, scoreRemeasure } from './egdesk-memory-real-plan.mjs'

// Sends the pre-built measurement requests, one at a time, to the OFFICIAL Decisions endpoint. For Main to run after the user approves.
//  - The key comes from the caller (the CLI reads one environment variable); it is used only in the Authorization header of the POST and is
//    never logged, stored, put in results, or echoed in an error.
//  - Every request body is re-hashed and compared with the plan before ANY request is sent; a mismatch sends nothing.
//  - No retries. The first non-200 answer or network error stops the run; later requests are marked not sent.
//  - A token ceiling (estimated total x 1.25 unless given) refuses to start rather than overspend.
//  - redirect: 'error', per-request timeout, official endpoint only (the endpoint is not a parameter).
const OFFICIAL = DECISIONS_ENDPOINT
if (OFFICIAL !== 'https://api.openai.com/v1/decisions') throw new Error('unexpected Decisions endpoint')

export function planTable(plan) {
  return plan.runs.flatMap(run => run.requests.map(r => ({ run: run.id, position: run.position, name: r.name, stage: r.stage, questions: r.questions, bytes: r.bytes, sha256: r.sha256, estInputTokens: r.estInputTokens })))
}

/** Compare a rebuilt plan with a saved plan.json (names, order, sha256, bytes). Returns the list of differences. */
export function diffPlan(plan, saved) {
  const mine = planTable(plan), theirs = Array.isArray(saved?.requests) ? saved.requests : []
  const diffs = []
  if (mine.length !== theirs.length) diffs.push(`request count ${mine.length} != ${theirs.length}`)
  mine.forEach((row, i) => { const t = theirs[i]; if (!t || t.name !== row.name || t.sha256 !== row.sha256 || t.bytes !== row.bytes) diffs.push(`request ${i + 1} (${row.name}) differs`) })
  return diffs
}

/**
 * runMeasurement({ plan, key, send = false, fetchImpl = fetch, maxEstimatedTokens, timeoutMs = 20000, now })
 * -> { sent, stoppedBecause, results, scorecard, totals }. With send = false nothing leaves the process (a dry run).
 */
export async function runMeasurement({ plan, key = null, send = false, fetchImpl = globalThis.fetch, maxEstimatedTokens = null, timeoutMs = 20000, now = () => performance.now(), score = scorePlan } = {}) {
  const table = planTable(plan)
  const estValid = table.every(r => typeof r.estInputTokens === 'number' && Number.isFinite(r.estInputTokens) && r.estInputTokens >= 0)
  const totals = { requests: table.length, estInputTokens: estValid ? table.reduce((n, r) => n + r.estInputTokens, 0) : Number.NaN }
  const ceiling = Number.isFinite(maxEstimatedTokens) ? maxEstimatedTokens : (estValid ? Math.ceil(totals.estInputTokens * 1.25) : Number.NaN)
  const reqTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2147483647) : 20000
  const results = {}
  const recordResult = (name, value) => Object.defineProperty(results, String(name), { value, enumerable: true, writable: true, configurable: true })
  if (send !== true) return { sent: 0, stoppedBecause: 'dry_run', results, scorecard: null, totals, ceiling }
  if (typeof key !== 'string' || key.length < 20 || /[\s\x00-\x1f\x7f]/.test(key)) return { sent: 0, stoppedBecause: 'no_key', results, scorecard: null, totals, ceiling }
  if (!estValid || !(totals.estInputTokens <= ceiling)) return { sent: 0, stoppedBecause: 'over_token_ceiling', results, scorecard: null, totals, ceiling }
  // Nothing is sent unless every body still hashes to what the plan says. Serialize once to eliminate double-serialization TOCTOU.
  const { createHash } = await import('node:crypto')
  const prepared = []
  for (const run of plan.runs) for (const r of run.requests) {
    const text = JSON.stringify(r.body)
    if (typeof text !== 'string' || createHash('sha256').update(text).digest('hex') !== r.sha256) return { sent: 0, stoppedBecause: 'hash_mismatch', mismatch: r.name, results, scorecard: null, totals, ceiling }
    if (seedRefusal(text)) return { sent: 0, stoppedBecause: 'scenario_seed', mismatch: r.name, results, scorecard: null, totals, ceiling }
    prepared.push({ name: r.name, text })
  }
  let sent = 0, stoppedBecause = null
  for (const r of prepared) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), reqTimeoutMs)
    const started = now()
    try {
      const response = await fetchImpl(OFFICIAL, { method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: r.text })
      sent++
      let body = null
      try { body = await response.json() } catch { body = null }
      recordResult(r.name, { status: response.status, elapsedMs: Math.round(now() - started), openaiProcessingMs: response.headers?.get?.('openai-processing-ms') ?? null,
        usage: body?.usage ? { input_tokens: body.usage.input_tokens ?? null, output_tokens: body.usage.output_tokens ?? null } : null, answers: Array.isArray(body?.answers) ? body.answers : [] })
      if (response.status !== 200) { stoppedBecause = `http_${response.status}`; break }
    } catch (error) {
      recordResult(r.name, { status: 0, elapsedMs: Math.round(now() - started), error: error?.name === 'AbortError' ? 'timeout' : 'network', answers: [] })
      stoppedBecause = results[r.name]?.error ?? (error?.name === 'AbortError' ? 'timeout' : 'network'); break
    } finally { clearTimeout(timer) }
  }
  // Requests after a stop are simply absent from results: the scorer reports them as "not sent".
  return { sent, stoppedBecause, results, scorecard: score(plan, results), totals, ceiling }
}

export { RUNS, buildPlan, scorePlan, scoreRemeasure }
