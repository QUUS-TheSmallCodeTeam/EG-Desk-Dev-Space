// Decision model provider settings and the fallback call (round l, lane L102; flag EGDESK_DECISION_FALLBACK=on, default off).
//
// The main provider (Gemini Decision 1) answers every question. When it fails with a limit, a connection error, a timeout, a
// bad key or an outage, the SAME question is asked once more of the other provider (OpenAI gpt-6-luna, only while its key is
// saved). The fallback answer is judged with the fallback provider's OWN settings, never the main provider's:
//   - PROVIDER_SETTINGS holds, per provider, the whole threshold table (the keys of DEFAULT_DECISION_THRESHOLDS: relevance,
//     choice, margin, transition, ...) and the kinds of judgment the provider is NOT used for (`rest`).
//   - The callers read answers with the shared table (decisionThresholds, tuned on Gemini). So an answer from another provider
//     is re-expressed (calibrateAnswers) so that the shared bars give exactly the verdict that provider's own bars would give:
//     a piecewise-linear map through (provider bar -> shared bar) for every threshold, and a margin rule. No caller changed.
//     (Threshold overrides a caller passes are not part of this map; none of the current callers pass any.)
// A rate limit that clears in a minute (rate_limited) falls back for that one call only. A daily limit or spend limit
// (spend_limit_reached, no_credit) pins the day to the fallback until 00:00 KST (or the time the response named).
// With no usable fallback the original error is thrown and the caller carries on without decision context, as before.
//
// Egress: this layer adds no data and declares no data class. The fallback request goes through the same callers' gates. A request
// whose grant is bound to the main provider's key fingerprint (scoped history: authorizeDispatch) is refused for the other recipient
// by the client itself (evidence_unavailable) and never falls back. Keys are read by each provider's own client only.
import { DECISION_ERROR_CODES, DecisionError } from './egdesk-decision-client.mjs'
import { DEFAULT_DECISION_THRESHOLDS } from './egdesk-decision-questions.mjs'

export const DECISION_FALLBACK_FLAG = 'EGDESK_DECISION_FALLBACK'
export const decisionFallbackEnabled = (env = process.env) => env?.[DECISION_FALLBACK_FLAG] === 'on'
export const DECISION_PROVIDER_WORDS = Object.freeze(['gemini', 'openai'])

// Judgment kinds that can be rested for a provider (closed words; judgmentKindOf names them from question names).
export const JUDGMENT_KINDS = Object.freeze(['membrain_plan', 'membrain_structure', 'membrain_create', 'membrain_facts'])
// L110: planCreate (egdesk-membrain-create.mjs) asks `statement` and `subject`; no other question uses those two names (checked by test).
// L112 (merged by Main): the plan-time questions of a created plan (egdesk-membrain-plan-time.mjs, time_presence..time_day) are part of creating; exact names, since
// the turn-context judgment has its own time_intent. L114: the fact memo asks membrain_fact_*.
const KIND_NAMES = Object.freeze([[/^(plan|transition_kind)$/, 'membrain_plan'], [/^(plan_part|replacement|plan_target)$/, 'membrain_structure'],
  [/^(membrain_create|statement$|subject$|time_(presence|basis|unit|offset|month|part|day)$)/, 'membrain_create'], [/^membrain_(fact|remember)/, 'membrain_facts']])
export function judgmentKindOf(request) {
  const names = (Array.isArray(request?.questions) ? request.questions : []).map(q => (typeof q?.name === 'string' ? q.name : ''))
  for (const [pattern, kind] of KIND_NAMES) if (names.some(name => pattern.test(name))) return kind
  return null
}

/**
 * Per provider settings. Gemini: exactly today's table (measured on Gemini). OpenAI: initial, conservative values (not yet measured
 * by EG-Desk; calibrate from the provider-stamped calibration log and the L107 comparison frame). Basis, from the owner's research
 * of the OpenAI Decisions API: its probabilities are extreme (the range of its outputs is only about 20% wide), so another model's
 * bar does not carry over; confidence >= 0.8 was right for 199 of 201 items, so the errors sit in the middle band, which the higher
 * bars cut off; it is weak at ordered procedures, counting and contrapositive reasoning, so questions that need those get a higher
 * bar and the MemBrain plan-change, structure and create judgments are rested while OpenAI is the one answering.
 */
export const PROVIDER_SETTINGS = Object.freeze({
  gemini: Object.freeze({
    thresholds: DEFAULT_DECISION_THRESHOLDS,
    rest: Object.freeze([]),
  }),
  openai: Object.freeze({
    thresholds: Object.freeze({
      relevant: 0.6, // attach a context item (Gemini 0.5): the middle band is where its errors are
      relevantStrict: 0.9, // planned or hypothetical item to a present-tense question (0.8): needs the time reasoning it is weak at
      choice: 0.85, // act on a choice (0.75): the 0.8+ band is 199/201 right, so 0.85 keeps that band with a small margin
      margin: 0.25, // top-1 minus top-2 (0.2): extreme outputs make a thin margin mean a real tie
      done: 0.92, // the browsing goal is reached (0.85)
      pageState: 0.8, // route on a page state (0.7)
      transition: 0.90, // propose a timeline transition (Gemini 0.80): a wrong plan change is the costliest mistake
      saveBranch: 0.8, // offer to keep a what-if branch (0.7)
    }),
    rest: Object.freeze([...JUDGMENT_KINDS]),
  }),
})
// Round l (L156, EGDESK_DECISION_OPENAI_TABLE='gemini', default off; any other value is off): OpenAI's threshold table is the Gemini table (margin included),
// for the fallback call and for OpenAI as main alike. The rest list and the Gemini table are untouched. Read from the environment at call time like the other flags.
export const DECISION_OPENAI_TABLE_FLAG = 'EGDESK_DECISION_OPENAI_TABLE'
export const decisionOpenAiTableIsGemini = (env = process.env) => env?.[DECISION_OPENAI_TABLE_FLAG] === 'gemini'
export const providerThresholds = (provider, env = process.env) => (provider === 'openai' && decisionOpenAiTableIsGemini(env) ? PROVIDER_SETTINGS.gemini : (typeof provider === 'string' && Object.hasOwn(PROVIDER_SETTINGS, provider) ? PROVIDER_SETTINGS[provider] : PROVIDER_SETTINGS.gemini)).thresholds
export const providerRuns = (provider, kind) => !kind || !(typeof provider === 'string' && Object.hasOwn(PROVIDER_SETTINGS, provider) ? PROVIDER_SETTINGS[provider].rest : []).includes(kind)

// ---- re-expressing a provider's answer for the shared bars ----
const SHARED = DEFAULT_DECISION_THRESHOLDS
const bounded = value => Math.min(1, Math.max(0, value))

/** The knots (provider bar -> shared bar) of a provider; always monotone (checked by test), with (0,0) and (1,1). */
export function calibrationKnots(provider) {
  const own = providerThresholds(provider)
  const map = new Map([[0, 0], [1, 1]])
  for (const key of Object.keys(SHARED)) {
    if (key === 'margin') continue
    const from = own[key], to = SHARED[key]
    if (!Number.isFinite(from) || from <= 0 || from >= 1) continue
    map.set(from, Math.max(map.get(from) ?? 0, to))
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0])
}

export function calibrateProbability(provider, p) {
  if (!Number.isFinite(p)) return p
  const knots = calibrationKnots(provider)
  for (let i = 1; i < knots.length; i++) {
    const [x1, y1] = knots[i], [x0, y0] = knots[i - 1]
    if (p <= x1) return bounded(x1 === x0 ? y1 : y0 + ((p - x0) / (x1 - x0)) * (y1 - y0))
  }
  return bounded(p)
}

function calibrateRows(provider, rows, ownMargin, shared) {
  if (!Array.isArray(rows) || !rows.length) return rows
  const mapped = rows.map(row => ({ ...row, probability: calibrateProbability(provider, row.probability) }))
  if (mapped.length < 2) return mapped
  const rawMargin = rows[0].probability - rows[1].probability
  const top = mapped[0].probability
  if (rawMargin < ownMargin) mapped[1] = { ...mapped[1], probability: top } // thinner than the provider's own margin: an exact tie reads as uncertain
  else if (top - mapped[1].probability < shared) mapped[1] = { ...mapped[1], probability: Math.max(0, top - shared) } // not thinner: keep it clear of the shared margin
  return mapped
}

/**
 * calibrateAnswers(provider, answers) → answers re-expressed for the shared table. Pure; the answers are frozen like the client's.
 * A refusal, missing or invalid answer stays as it is (unknown).
 */
export function calibrateAnswers(provider, answers) {
  const own = providerThresholds(provider)
  const out = Object.create(null)
  for (const [name, answer] of Object.entries(answers ?? {})) {
    if (answer?.type === 'predicate') out[name] = Object.freeze({ ...answer, probability: calibrateProbability(provider, answer.probability) })
    else if (answer?.type === 'choice' || answer?.type === 'score') {
      out[name] = Object.freeze({ ...answer, confidence: calibrateProbability(provider, answer.confidence),
        probabilities: Object.freeze(calibrateRows(provider, answer.probabilities, own.margin, SHARED.margin)) })
    } else out[name] = answer
  }
  return Object.freeze(out)
}

// ---- the fallback client ----
// Errors that mean "this provider cannot answer now". A bad request, a blocked prompt, the local budget, a cancelled request and a
// refused history transfer are not provider trouble and never fall back.
const FALLBACK_CODES = new Set(['rate_limited', 'spend_limit_reached', 'no_credit', 'server_error', 'timeout', 'unreachable', 'not_configured', 'invalid_key', 'model_unavailable'])
const DAY_PIN_CODES = new Set(['spend_limit_reached', 'no_credit'])
const SHORT_PIN_MS = { invalid_key: 60_000, model_unavailable: 60_000 }
const KST_OFFSET_MS = 9 * 3600 * 1000, DAY_MS = 24 * 3600 * 1000
const RECENT_FALLBACK_MS = 60_000

/** The next 00:00 KST after `time` (ms). */
export const nextKstMidnight = time => (Math.floor((time + KST_OFFSET_MS) / DAY_MS) + 1) * DAY_MS - KST_OFFSET_MS

const stamp = (error, provider) => { try { if (error && typeof error === 'object') error.provider = provider } catch {} return error }

/**
 * createFallbackDecisionClient({ main: { provider, client, hasKey }, other: { provider, client, hasKey }, now? })
 * client.decide(request) as the plain client's, plus `provider` (and `fellBackFrom` = the main provider's closed error code) on the result;
 * `provider` on a thrown error is the provider that was asked last. client.fallback.status() / degraded() read the state.
 */
export function createFallbackDecisionClient({ main, other, now = Date.now } = {}) {
  let pinnedUntil = 0, pinnedCode = null, lastProvider = null, lastAt = 0, lastCode = null // lastCode: the main provider's closed error code behind the latest fallback answer (L121 status line)
  const answered = provider => { lastProvider = provider; lastAt = now() }
  const pinned = () => pinnedUntil > now()
  const degraded = () => pinned() || (lastProvider === other.provider && now() - lastAt < RECENT_FALLBACK_MS)
  const pin = error => {
    const code = error?.code
    if (DAY_PIN_CODES.has(code)) pinnedUntil = Math.max(nextKstMidnight(now()), Number.isFinite(error?.retryAfterMs) ? now() + error.retryAfterMs : 0)
    else if (typeof code === 'string' && Object.hasOwn(SHORT_PIN_MS, code)) pinnedUntil = now() + SHORT_PIN_MS[code]
    else return
    pinnedCode = code
  }
  async function ask(side, request) {
    try { return await side.client.decide(request) } catch (error) { throw stamp(error, side.provider) }
  }
  return Object.freeze({
    model: main.client.model, provider: main.provider, endpoint: main.client.endpoint,
    async decide(request = {}) {
      const kind = judgmentKindOf(request)
      let primaryError = null
      if (providerRuns(main.provider, kind)) {
        if (!pinned()) {
          try { const out = await ask(main, request); answered(main.provider); lastCode = null; return { ...out, provider: main.provider } } catch (error) {
            if (!(error instanceof DecisionError) || !FALLBACK_CODES.has(error.code)) throw error
            primaryError = error; pin(error)
          }
        } else primaryError = stamp(new DecisionError(pinnedCode, `The main decision provider is skipped until its limit resets (${pinnedCode})`), main.provider)
      } else primaryError = stamp(new DecisionError('model_unavailable', 'This judgment is not run by the main decision provider'), main.provider)
      if (!other.hasKey()) throw primaryError
      if (!providerRuns(other.provider, kind)) throw stamp(new DecisionError('model_unavailable', `This judgment is rested while ${other.provider} answers`), other.provider)
      const out = await ask(other, request)
      answered(other.provider)
      lastCode = DECISION_ERROR_CODES.includes(primaryError.code) ? primaryError.code : 'error'
      return { ...out, answers: calibrateAnswers(other.provider, out.answers), provider: other.provider, fellBackFrom: DECISION_ERROR_CODES.includes(primaryError.code) ? primaryError.code : 'error' }
    },
    verifyKey: (apiKey, options) => main.client.verifyKey(apiKey, options),
    fallback: Object.freeze({
      degraded,
      lastProvider: () => lastProvider,
      status: () => Object.freeze({ main: main.provider, other: other.provider, pinned: pinned(), pinnedUntil: pinned() ? pinnedUntil : null, pinnedCode: pinned() ? pinnedCode : null, otherKey: other.hasKey() === true, lastProvider, lastCode, lastAt, degraded: degraded() }),
    }),
  })
}

/**
 * A calibration log whose entries also carry the provider that answered (a closed word, the judgment's turn when the call log knows it,
 * else the latest answer). `provider` is read by the log's whitelist; with no answer yet nothing is added.
 */
export function stampCalibrationProvider(log, source) {
  if (!log || typeof source !== 'function') return log
  return Object.create(log, { record: { enumerable: true, value: raw => {
    let provider = null
    try { provider = source() } catch {}
    return log.record(raw && typeof raw === 'object' && DECISION_PROVIDER_WORDS.includes(provider) && raw.provider === undefined ? { ...raw, provider } : raw)
  } } })
}
