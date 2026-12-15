// Round l (L107): decision-model comparison frame. A DEVELOPMENT TOOL: nothing in the app imports it and the app's behaviour is unchanged.
// It sends the questions EG-Desk really builds (planTimelineTransition, planStructureChange, prepareTurnContext: called as they are, only with a
// wrapped client) for the scenario sentences of egdesk-decision-compare-scenarios.mjs to the providers it is given, each question also with the
// options in another order, and computes: same-answer rate between providers, order invariance, rate over the provider's bar, rate matching the
// answer table, and latency p50/p90. The call log of the app holds no question text, so the questions are rebuilt from the scenario sentences.
// Egress (EGRESS_SITES): what it sends is run_text (the scenario sentence) and memory_page (plan/concept labels and summaries of the public seed
// ontology), each asked of the shared gate (guardClient) before any request. Synthetic data only. Keys never pass through this file: a provider
// arrives as { name, client } and the CLI (scripts/egdesk-decision-compare.mjs) reads keys; secrets are checked out of the written result.
// New provider (Liquid d1.3-ultra, Baseten, Bison 31B ...): any object { name, client: { decide(request) } , thresholds? } where decide takes the
// OpenAI-shaped request of egdesk-decision-client.mjs and returns { answers, model, usage, latencyMs } or throws DecisionError. See assertCompareProvider.
import { performance } from 'node:perf_hooks'
import { DecisionError } from './egdesk-decision-client.mjs'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { candidatesFromOntologyGraph, planTimelineTransition, prepareTurnContext } from './egdesk-context-setup.mjs'
import { planFact } from './egdesk-membrain-facts.mjs'
import { planCreate, CREATE_NONE, readReplaced } from './egdesk-membrain-create.mjs'
import { planItemSummary, planStructureChange, CONCEPT_NONE, CONCEPT_NONE_NEW } from './egdesk-membrain-ontology.mjs'
import { decisionThresholds } from './egdesk-decision-questions.mjs'
import { PROVIDER_SETTINGS, providerThresholds } from './egdesk-decision-provider-fallback.mjs'
import { COMPARE_SCENARIOS } from './egdesk-decision-compare-scenarios.mjs'
import { planScreenContext } from './egdesk-screen-context.mjs'
import { RETRY_WAITS_MS, isRateLimited } from './egdesk-membrain-batch.mjs'

const SNAPSHOT_PREFIX = 'ontology-snapshot:'
export const DEFAULT_MAX_CALLS = 200
export const DEFAULT_COMPARE_TIMEOUT_MS = 10_000
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)

// ---- round m (L175): retry and --rpm for every real call of the frame ----------------------------------------------------------------------------
/**
 * retryingClient(inner, { rpm, retryWaits, now, sleep }) -> { decide(request), retries, lastFailureRateLimited }
 * Same way as the batch tool (L158b): a rate_limited / 429 / RESOURCE_EXHAUSTED failure is waited out (5 s, 15 s, 45 s; the error's own retryAfterMs wins) and sent again; any other failure passes through at once.
 * rpm (default Infinity = no limit, as before): at most this many real sends of this client in any 60 seconds, retries included. A call that succeeds the first time goes through untouched
 * (no wait, no extra field), so a run without failures is byte for byte what it was. After the last retry the failure is thrown as it came; lastFailureRateLimited tells the caller it was a rate limit.
 */
export function retryingClient(inner, { rpm = Infinity, retryWaits = RETRY_WAITS_MS, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  if (rpm !== Infinity && (!Number.isFinite(rpm) || rpm <= 0)) throw new RangeError('rpm must be a positive number or Infinity')
  const sentAt = []
  const self = {
    retries: 0, lastFailureRateLimited: false,
    async decide(request) {
      for (let attempt = 0; ; attempt++) {
        if (Number.isFinite(rpm)) {
          while (sentAt.length && now() - sentAt[0] >= 60_000) sentAt.shift()
          if (sentAt.length >= rpm) { const wait = sentAt[0] + 60_000 - now(); if (wait > 0) await sleep(wait); while (sentAt.length && now() - sentAt[0] >= 60_000) sentAt.shift() }
          sentAt.push(now())
        }
        try {
          const out = await inner.decide(request)
          self.lastFailureRateLimited = false
          return out
        } catch (error) {
          const limited = isRateLimited(error)
          if (limited && attempt < retryWaits.length) {
            const given = Number.isFinite(error?.retryAfterMs) && error.retryAfterMs > 0 ? Math.round(error.retryAfterMs) : null
            self.retries += 1
            await sleep(given ?? retryWaits[attempt])
            continue
          }
          self.lastFailureRateLimited = limited
          throw error
        }
      }
    },
  }
  return self
}

// ---- option order variants ------------------------------------------------------------------------------------------------------------------
export const COMPARE_VARIANTS = Object.freeze({
  orig: list => list.slice(),
  rev: list => list.slice().reverse(),
  rot: list => { const k = Math.ceil(list.length / 2); return [...list.slice(k), ...list.slice(0, k)] },
})
export const DEFAULT_VARIANTS = Object.freeze(['orig', 'rev', 'rot'])

export function parseVariants(text) {
  const names = String(text ?? DEFAULT_VARIANTS.join(',')).split(',').map(s => s.trim()).filter(Boolean)
  const bad = names.filter(n => !Object.hasOwn(COMPARE_VARIANTS, n))
  if (bad.length) throw new RangeError(`unknown order variant: ${bad.join(', ')}`)
  const unique = [...new Set(names)]
  if (unique.length < 2) throw new RangeError('at least 2 order variants are needed (the order-invariance rate compares them)')
  return unique
}

/** The same request with every choice question's options in the variant's order. Predicates and scores are untouched. */
export function permuteRequest(request, variant) {
  const order = Object.hasOwn(COMPARE_VARIANTS, variant) ? COMPARE_VARIANTS[variant] : null
  if (!order) throw new RangeError(`unknown order variant: ${variant}`)
  if (!record(request) || !Array.isArray(request.questions)) return request
  return { ...request, questions: request.questions.map(q => (q?.type === 'choice' && Array.isArray(q.choices) ? { ...q, choices: order(q.choices) } : q)) }
}

// ---- seed graph states -----------------------------------------------------------------------------------------------------------------------
const clone = value => JSON.parse(JSON.stringify(value))
const FUTURE_ID = 'company-server@future', PRESENT_ID = 'company-server@present'

/** afterS2: the planned snapshot uses a new concept NAS where the server rack was (the plan stays open). */
export function graphAfterS2(seed) {
  const graph = clone(seed)
  const rack = graph.nodes.find(n => n.id === 'server-rack')
  if (!graph.nodes.some(n => n.id === 'nas')) {
    graph.nodes.push({ id: 'nas', label: 'NAS', layer: rack?.layer ?? 'architecture', type: rack?.type ?? 'hardware_resource', summary: 'Network-attached storage planned as the future company server host.', aliases: [], body: '# NAS\n\nNetwork-attached storage planned as the future company server host.' })
  }
  const swap = o => { if (o.snapshotId === FUTURE_ID && o.conceptId === 'server-rack') { o.conceptId = 'nas'; o.label = 'NAS' } }
  graph.occurrences.forEach(swap)
  for (const snap of graph.snapshots) if (snap.snapshotId === FUTURE_ID) (snap.occurrences ?? []).forEach(o => { if (o.conceptId === 'server-rack') { o.conceptId = 'nas'; o.label = 'NAS' } })
  return graph
}

/** afterS3: planned -> present (observed), old present -> past (superseded). */
export function graphAfterS3(seed) {
  const graph = graphAfterS2(seed)
  const relabel = (item, from, to) => { if (typeof item.label === 'string') item.label = item.label.replace(from, to) }
  const move = (item, slice, status) => { item.timeSlice = slice; item.status = status }
  for (const snap of graph.snapshots) {
    if (snap.snapshotId === FUTURE_ID) { move(snap, 'present', 'observed'); snap.label = '회사 서버 · 현재'; snap.continuesFrom = PRESENT_ID }
    else if (snap.snapshotId === PRESENT_ID) { move(snap, 'past', 'superseded'); snap.label = '회사 서버 · 과거'; delete snap.continuesFrom }
  }
  for (const o of graph.occurrences) {
    if (o.snapshotId === FUTURE_ID) move(o, 'present', 'observed')
    else if (o.snapshotId === PRESENT_ID) move(o, 'past', 'superseded')
  }
  for (const n of graph.nodes) {
    if (n.snapshotId === FUTURE_ID) { n.timeSlice = 'present'; n.snapshotStatus = 'observed'; relabel(n, '미래', '현재') }
    else if (n.snapshotId === PRESENT_ID) { n.timeSlice = 'past'; n.snapshotStatus = 'superseded'; relabel(n, '현재', '과거') }
  }
  return graph
}

export function graphStates(seed) {
  return { seed, afterS2: graphAfterS2(seed), afterS3: graphAfterS3(seed) }
}

// ---- tasks -----------------------------------------------------------------------------------------------------------------------------------
// rich (L130, flag EGDESK_MEMBRAIN_PLAN_SUMMARY): the plan node's own sentence in front, as the app builds it; off = as before
export function openPlansOf(graph, { rich = false } = {}) {
  return candidatesFromOntologyGraph(graph).filter(item => item.id.startsWith(SNAPSHOT_PREFIX) && item.timeSlice === 'planned')
    .map(item => (item.summary ? item : { ...item, summary: planItemSummary(graph, item.id.slice(SNAPSHOT_PREFIX.length), { rich }) }))
}

// ---- flag combinations (L130) ------------------------------------------------------------------------------------------------------------------
// A combination is a provider entry with a name suffix: default (nothing), rich (EGDESK_MEMBRAIN_PLAN_SUMMARY), ctx (earlier messages, EGDESK_MEMBRAIN_RECENT_CONTEXT),
// rich-ctx (both). Its records carry the provider name 'gemini-rich', so the metrics tables and the agreement rates treat each as one column.
// L134: the suffix -q = EGDESK_MEMBRAIN_PLAN_QUESTION (the plan question asks what the message is about). 'all' = the four L130 combinations; all-q = all eight.
// L138: 'facts' / 'facts-targets' = the fact memo question without / with EGDESK_MEMBRAIN_FACT_TARGETS (only the 'fact' task reads it); not part of 'all' or 'all-q'.
const L134_COMBOS = Object.freeze(['default', 'rich', 'ctx', 'rich-ctx', 'q', 'rich-q', 'ctx-q', 'rich-ctx-q'])
// Main merge (L134 + L138): COMBO_NAMES stays the eight plan combinations (the 'all-q' set the L134 tests pin); the fact combinations are their own list.
export const COMBO_NAMES = Object.freeze([...L134_COMBOS])
// L149: 'facts-change' = facts + EGDESK_MEMBRAIN_CHANGE_FACT (the 'changed' kind of the fact question; --live-change sentences M1..M4).
export const FACT_COMBO_NAMES = Object.freeze(['facts', 'facts-targets', 'facts-change'])
// L142: the suffix -sq = EGDESK_MEMBRAIN_STRUCTURE_QUESTION (the part/replacement questions of a plan change); it goes after -q (q-sq); not part of 'all' or 'all-q'.
// L144: the suffix -replace = EGDESK_MEMBRAIN_REPLACE (the dropped question of a present state, task 'dropped': branch options plus the inside question); 'replace' and 'q-sq-replace' (with the plan-change frame as well).
export const STRUCTURE_COMBO_NAMES = Object.freeze(['sq', 'q-sq', 'rich-q-sq', 'ctx-q-sq', 'rich-ctx-q-sq', 'replace', 'q-sq-replace'])
// L143: 'subject-detail' / 'ctx-subject-detail' = the create subject question without / with the subject's present parts and open plan in the option description (EGDESK_MEMBRAIN_SUBJECT_DETAIL); ctx adds the earlier messages
// L148: the suffix -ps = EGDESK_MEMBRAIN_PARTIAL_STEP (the 'partial' transition kind); goes last (q-ps, q-sq-ps); not part of 'all' or 'all-q'.
export const PARTIAL_COMBO_NAMES = Object.freeze(['ps', 'q-ps', 'q-sq-ps', 'ctx-q-ps', 'rich-q-ps'])
export const CREATE_COMBO_NAMES = Object.freeze(['subject-detail', 'ctx-subject-detail'])
const KNOWN_COMBOS = Object.freeze([...COMBO_NAMES, ...FACT_COMBO_NAMES, ...STRUCTURE_COMBO_NAMES, ...PARTIAL_COMBO_NAMES, ...CREATE_COMBO_NAMES])
const L130_COMBOS = Object.freeze(['default', 'rich', 'ctx', 'rich-ctx'])
export function parseCombos(text) {
  const names = String(text ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const list = names.length === 1 && names[0] === 'all' ? [...L130_COMBOS] : names.length === 1 && names[0] === 'all-q' ? [...L134_COMBOS] : names
  const bad = list.filter(n => !KNOWN_COMBOS.includes(n))
  if (bad.length || !list.length) throw new RangeError(`unknown combination: ${bad.join(', ') || '(none)'}; use all, all-q or ${KNOWN_COMBOS.join(',')}`)
  return [...new Set(list)]
}
// ---- threshold columns (L150) ------------------------------------------------------------------------------------------------------------------
// --threshold openai=0.9,0.8,0.7: one column per value, named openai@0.90. Assumption (simplest): the value replaces EVERY probability bar of that provider
// (relevant, relevantStrict, choice, done, pageState, transition, saveBranch) for every question and use; the margin bar (top-1 minus top-2) is not a probability bar and
// keeps the provider's own value. The columns of one provider share one model answer per identical request (shareAnswers), so more columns do not add calls
// for the questions they have in common; only a chain that goes another way (e.g. a plan change asks the structure questions) asks more.
export const THRESHOLD_BAR_KEYS = Object.freeze(['relevant', 'relevantStrict', 'choice', 'done', 'pageState', 'transition', 'saveBranch'])
export function parseThresholdOption(texts) {
  const out = new Map()
  for (const text of [].concat(texts ?? [])) {
    const m = /^([a-z][a-z0-9_-]*)=(.+)$/.exec(String(text).trim())
    if (!m) throw new RangeError('--threshold needs <provider>=<value>[,<value>...] (e.g. openai=0.9,0.8,0.7)')
    // a value is a number from 0 to 1 or a provider name (L155: that provider's whole question-by-question table, margin included)
    const values = m[2].split(',').map(v => v.trim()).filter(Boolean).map(v => (/^(0(\.\d+)?|1(\.0+)?)$/.test(v) ? Number(v) : Object.hasOwn(PROVIDER_SETTINGS, v) ? v : NaN))
    if (!values.length || values.some(v => typeof v === 'number' && !Number.isFinite(v))) throw new RangeError(`--threshold ${m[1]}: values must be numbers from 0 to 1 or a provider name (${Object.keys(PROVIDER_SETTINGS).join(', ')})`)
    out.set(m[1], [...new Set([...(out.get(m[1]) ?? []), ...values])])
  }
  return out
}
/** providers → one entry per (provider, value) for the providers named in the map ({ name -> [values] }); others stay. Entries carry thresholdOverride (the value). */
export function expandThresholds(providers, map) {
  if (!map || !map.size) return providers
  const out = []
  for (const provider of providers) {
    const values = map.get(provider.name)
    if (!values) { out.push(provider); continue }
    for (const value of values) out.push({ ...provider, name: `${provider.name}@${typeof value === 'string' ? value : value.toFixed(2)}`, thresholdOverride: value, shareAnswers: true,
      thresholds: typeof value === 'string' ? { ...(provider.thresholds ?? {}), ...providerThresholds(value) }
        : { ...(provider.thresholds ?? {}), ...Object.fromEntries(THRESHOLD_BAR_KEYS.map(key => [key, value])) } })
  }
  return out
}

/** providers x combos → provider entries (richSummary, recent set per combo); recent: the earlier messages the ctx combos send. Without combos the providers are returned as they are. */
export function expandCombos(providers, { combos = null, recent = [] } = {}) {
  if (!combos) return providers
  const out = []
  for (const provider of providers) for (const combo of combos) {
    out.push({ ...provider, name: combo === 'default' ? provider.name : `${provider.name}-${combo}`, combo,
      richSummary: /(^|-)rich(-|$)/.test(combo), ...(planQuestion(combo) ? { planQuestion: true } : {}), ...(structureQuestion(combo) ? { structureQuestion: true } : {}), ...(replaceFlag(combo) ? { replace: true } : {}), ...(partialFlag(combo) ? { partialStep: true } : {}), ...(combo === 'facts-targets' ? { factTargets: true } : {}), ...(combo === 'facts-change' ? { changeFact: true } : {}), ...(/(^|-)subject-detail$/.test(combo) ? { subjectDetail: true } : {}), ...(/(^|-)ctx(-|$)/.test(combo) ? { recent: cleanRecentList(recent) } : {}) })
  }
  return out
}
const planQuestion = combo => /(^|-)q(-sq)?(-replace)?(-ps)?$/.test(combo)
const structureQuestion = combo => /(^|-)sq(-replace)?(-ps)?$/.test(combo)
const replaceFlag = combo => /(^|-)replace(-ps)?$/.test(combo)
const partialFlag = combo => /(^|-)ps$/.test(combo)
const cleanRecentList = list => (Array.isArray(list) ? list.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()) : [])

/** The (scenario, task, variant) groups of a run, in run order: all providers answer one group before the next one starts. */
export function buildGroups({ scenarios = COMPARE_SCENARIOS, variants = DEFAULT_VARIANTS, only = null } = {}) {
  const groups = []
  for (const scenario of scenarios) {
    if (only && !only.includes(scenario.id)) continue
    for (const task of scenario.tasks) for (const variant of variants) groups.push({ scenario, task, variant })
  }
  return groups
}

// a change sentence asks the part question and then the replacement question (2 calls after the transition call)
const expectedCalls = scenario => ({ transition: 1 + (scenario.expect?.structure ? 2 : 0), context: 1, fact: 1, create: 1, dropped: 1 })
/** Calls to expect and the worst case (the model may say "changed" for any sentence: +2 each) for a run, per provider and in all. */
export function estimateCalls({ scenarios = COMPARE_SCENARIOS, variants = DEFAULT_VARIANTS, providers = 1, only = null, columns = providers } = {}) {
  let expected = 0, max = 0
  for (const { scenario, task } of buildGroups({ scenarios, variants, only })) {
    expected += expectedCalls(scenario)[task]
    max += task === 'transition' ? 3 : task === 'dropped' ? 2 : 1
  }
  return { perProvider: { expected, max }, total: { expected: expected * providers, max: max * columns }, groups: buildGroups({ scenarios, variants, only }).length }
}

// ---- providers -------------------------------------------------------------------------------------------------------------------------------
export function assertCompareProvider(provider) {
  if (!record(provider) || !/^[a-z][a-z0-9_@.-]{0,40}$/.test(String(provider.name ?? ''))) throw new TypeError('a compare provider needs a name like "openai", "liquid-d1_3-ultra"')
  if (!record(provider.client) || typeof provider.client.decide !== 'function') throw new TypeError(`provider ${provider.name} needs client.decide(request)`)
  if (provider.thresholds !== undefined && !record(provider.thresholds)) throw new TypeError(`provider ${provider.name}: thresholds must be an object`)
  return provider
}

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] : null)
export const latencySummary = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  return { n: sorted.length, p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9) }
}

// ---- one task for one provider ---------------------------------------------------------------------------------------------------------------
const failureCode = error => (error instanceof DecisionError ? error.code : 'unreachable')

// L154: an expected name may be a string or an array of strings (any one is right); the same graph is named differently by a conversation graph ('맥북') and the work seed graph ('MacBook').
const namesOf = wanted => (Array.isArray(wanted) ? wanted : [wanted])
const nameMatches = (wanted, got) => namesOf(wanted).includes(got)
const wantedIn = (wanted, choices) => namesOf(wanted).find(w => choices.some(x => x.value === w))

function matchFact(result, expect) {
  if (!expect) return null
  if (!expect.status.includes(result.status)) return false
  if (expect.label && !nameMatches(expect.label, result.fact?.label)) return false
  if (expect.notLabel && nameMatches(expect.notLabel, result.fact?.label)) return false
  return true
}

function matchCreate(result, expect) {
  if (!expect) return null
  if (!expect.status.includes(result.status)) return false
  if (expect.statement && result.receipt?.statement?.value !== expect.statement) return false
  if (expect.subject && !nameMatches(expect.subject, result.receipt?.subject?.value)) return false
  return true
}

function matchTransition(result, expect) {
  if (!expect) return null
  if (!expect.status.includes(result.status)) return false
  if (expect.itemId && (result.proposal?.itemId ?? result.item?.id) !== expect.itemId) return false
  if (expect.to && result.proposal?.to !== expect.to) return false
  if (expect.cancelled && result.proposal?.status !== 'cancelled') return false
  return true
}

/**
 * runOne({ group, provider, graphs, gate, counter, now, timeoutMs }) → records[] (one per task step: transition, structure, context)
 * A record: { scenario, task, variant, provider, outcome (the model's own answers, thresholds not applied), decision, correct|null, confident, error|null, latencies, calls }
 */
export async function runOne({ group, provider, graphs, counter, timeoutMs = DEFAULT_COMPARE_TIMEOUT_MS, clock = () => performance.now() }) {
  const { scenario, task, variant } = group
  const graph = graphs[scenario.graph]
  const thresholds = decisionThresholds(provider.thresholds)
  const latencies = []
  let calls = 0, lastError = null, lastRateLimited = false
  // L144: each choice answer's top 3 options with their probabilities, in call order (the cause view: where the probability splits)
  const tops = []
  const topOf = from => Object.fromEntries(tops.slice(from))
  const client = {
    async decide(request) {
      const sent = permuteRequest(request, variant)
      // L150: columns of one provider that differ only by bar share the answer to an identical request (no new call)
      const shared = provider.shareAnswers === true ? ((counter.answers ??= new WeakMap()).get(provider.client) ?? (counter.answers.set(provider.client, new Map()), counter.answers.get(provider.client))) : null
      const sharedKey = shared ? JSON.stringify(sent) : null
      if (shared?.has(sharedKey)) return shared.get(sharedKey)
      if (counter.used >= counter.max) { counter.capped = true; throw new DecisionError('budget_exceeded', 'call cap of this comparison reached') }
      counter.used += 1; calls += 1
      const started = clock()
      try {
        const out = await provider.guarded.decide(sent)
        shared?.set(sharedKey, out)
        latencies.push(Number.isFinite(out?.latencyMs) ? out.latencyMs : Math.max(0, clock() - started))
        for (const [name, answer] of Object.entries(out?.answers ?? {})) if (answer?.type === 'choice' && Array.isArray(answer.probabilities)) tops.push([name, answer.probabilities.slice(0, 3).map(row => `${row.value} ${Number(row.probability).toFixed(2)}`)])
        return out
      } catch (error) { lastError = failureCode(error); lastRateLimited = isRateLimited(error); throw error }
    },
  }
  const base = { scenario: scenario.id, variant, provider: provider.name }
  const records = []
  const order = Object.hasOwn(COMPARE_VARIANTS, variant) ? COMPARE_VARIANTS[variant] : null
  if (!order) throw new RangeError(`unknown order variant: ${variant}`)
  if (task === 'transition') {
    const recent = provider.recent?.length ? { recent: provider.recent } : {}
    const plan = await planTimelineTransition({ message: scenario.message, openItems: order(openPlansOf(graph, { rich: provider.richSummary === true })), client, thresholds, timeoutMs, ...recent, ...(provider.planQuestion === true ? { planQuestion: true } : {}), ...(provider.partialStep === true ? { partialStep: true } : {}) })
    const callsAfterPlan = calls, latAfterPlan = latencies.slice()
    if (plan.status === 'fallback' || plan.status === 'skipped') {
      records.push({ ...base, task: 'transition', outcome: null, decision: plan.status, correct: null, confident: false, error: plan.reason ?? lastError ?? 'skipped', latencies: latAfterPlan, calls: callsAfterPlan })
    } else {
      const r = plan.receipt
      records.push({ ...base, task: 'transition', outcome: `plan=${r?.plan?.value ?? '-'}|kind=${r?.kind?.value ?? '-'}`, decision: plan.status === 'proposal' ? `proposal:${plan.proposal.to}${plan.proposal.status ? `/${plan.proposal.status}` : ''}` : plan.status,
        correct: matchTransition(plan, scenario.expect?.transition), confident: plan.status !== 'uncertain', error: null,
        confidence: { plan: r?.plan?.confidence ?? null, kind: r?.kind?.confidence ?? null }, latencies: latAfterPlan, calls: callsAfterPlan })
    }
    if (plan.status === 'needs_reasoning' && plan.item?.id?.startsWith(SNAPSHOT_PREFIX)) {
      const before = calls, latBefore = latencies.length, topBefore = tops.length
      const changed = await planStructureChange({ graph, snapshotId: plan.item.id.slice(SNAPSHOT_PREFIX.length), planTitle: plan.item.title, message: scenario.message, client, thresholds, timeoutMs, ...recent, ...(provider.structureQuestion === true ? { structureQuestion: true } : {}) })
      const expect = scenario.expect?.structure
      const r = changed.receipt
      const failed = changed.status === 'fallback'
      records.push({ ...base, task: 'structure', outcome: failed ? null : `part=${r?.part?.value ?? '-'}|repl=${r?.replacement?.value ?? '-'}`,
        decision: changed.status, correct: failed || !expect ? null : changed.status === 'structure' && changed.structure.from === expect.from && (changed.structure.to ?? null) === expect.to,
        confident: changed.status !== 'uncertain', error: failed ? (lastError ?? 'fallback') : null,
        confidence: { part: r?.part?.confidence ?? null, replacement: r?.replacement?.confidence ?? null, ...(r?.inside ? { inside: r.inside.confidence ?? null } : {}) }, ...(r?.inside ? { inside: r.inside.value ?? null } : {}), top: topOf(topBefore), latencies: latencies.slice(latBefore), calls: calls - before })
    }
  } else if (task === 'create') {
    // L143: the create judgment (planCreate: statement + subject questions) on the graph; subjectDetail = the EGDESK_MEMBRAIN_SUBJECT_DETAIL option descriptions
    const recent = provider.recent?.length ? { recent: provider.recent } : {}
    const found = await planCreate({ graph, message: scenario.message, client, thresholds, timeoutMs, ...recent, ...(provider.subjectDetail === true ? { subjectDetail: true } : {}) })
    const r = found.receipt
    if (found.status === 'fallback' || found.status === 'skipped') {
      records.push({ ...base, task: 'create', outcome: null, decision: found.status, correct: null, confident: false, error: found.reason ?? lastError ?? 'skipped', latencies, calls })
    } else {
      records.push({ ...base, task: 'create', outcome: `statement=${r?.statement?.value ?? '-'}|subject=${r?.subject?.value ?? '-'}`, decision: found.status === 'create' ? `create:${found.create.mode}` : found.status,
        correct: matchCreate(found, scenario.expect?.create), confident: found.status !== 'uncertain', error: null,
        confidence: { statement: r?.statement?.confidence ?? null, subject: r?.subject?.confidence ?? null }, values: { statement: r?.statement?.value ?? null, subject: r?.subject?.value ?? null }, top: topOf(0), latencies, calls })
    }
  } else if (task === 'dropped') {
    // L144: the dropped question of a present state (readReplaced) on the subject's present composition; replace = EGDESK_MEMBRAIN_REPLACE (branch options + the inside question)
    const recent = provider.recent?.length ? { recent: provider.recent } : {}
    const found = await readReplaced({ graph, subjectId: scenario.subject ?? 'company-server', message: scenario.message, client, thresholds, timeoutMs, ...recent, ...(provider.replace === true ? { branch: true } : {}) })
    const r = found.receipt ?? {}
    const expect = scenario.expect?.dropped
    const status = found.drop ? 'drop' : r.state === 'skipped' ? 'skipped' : r.state === 'unreachable' || r.inside?.state === 'unreachable' ? 'fallback' : (r.state !== 'accepted' || (r.inside && r.inside.state !== 'accepted')) ? 'uncertain' : 'none'
    const failed = status === 'fallback' || status === 'skipped'
    records.push({ ...base, task: 'dropped', outcome: failed ? null : `drop=${r.value ?? '-'}${r.inside ? `|inside=${r.inside.value ?? '-'}` : ''}`, decision: found.drop ? `drop:${found.drop.label}` : status,
      correct: failed || !expect ? null : (expect.label ?? null) === null ? !found.drop : nameMatches(expect.label, found.drop?.label), confident: status !== 'uncertain', error: failed ? (lastError ?? status) : null,
      confidence: { part: r.confidence ?? null, ...(r.inside ? { inside: r.inside.confidence ?? null } : {}) }, top: topOf(0), latencies, calls })
  } else if (task === 'fact') {
    // L138: the fact memo (planFact) on the graph; factTargets = the EGDESK_MEMBRAIN_FACT_TARGETS candidate list
    const recent = provider.recent?.length ? { recent: provider.recent } : {}
    const found = await planFact({ graph, message: scenario.message, client, thresholds, timeoutMs, ...recent, ...(provider.factTargets === true ? { focus: true } : {}), ...(provider.changeFact === true ? { changeFact: true } : {}) })
    const r = found.receipt
    if (found.status === 'fallback' || found.status === 'skipped') {
      records.push({ ...base, task: 'fact', outcome: null, decision: found.status, correct: null, confident: false, error: found.reason ?? lastError ?? 'skipped', latencies, calls })
    } else {
      records.push({ ...base, task: 'fact', outcome: `kind=${r?.kind?.value ?? '-'}|target=${r?.target?.value ?? '-'}`, decision: found.status === 'fact' ? `fact:${found.fact.label}` : found.status,
        correct: matchFact(found, scenario.expect?.fact), confident: found.status !== 'uncertain', error: null,
        confidence: { kind: r?.kind?.confidence ?? null, target: r?.target?.confidence ?? null }, top: topOf(0), latencies, calls })
    }
  } else if (task === 'context') {
    const candidates = order(candidatesFromOntologyGraph(graph, { selfSkip: true }))
    const result = await prepareTurnContext({ message: scenario.message, candidates, client, thresholds, timeoutMs, cacheScope: 'cmp' })
    if (result.status === 'fallback' || result.status === 'skipped') {
      records.push({ ...base, task: 'context', outcome: null, decision: result.status, correct: null, confident: false, error: result.reason ?? lastError ?? 'skipped', latencies, calls })
    } else {
      const r = result.receipt
      const keyIds = (scenario.expect?.context?.selects ?? []).filter(id => r.selected.some(s => s.id === id))
      const expect = scenario.expect?.context
      records.push({ ...base, task: 'context', outcome: `answer=${r.answerType.value ?? '-'}|time=${r.timeIntent.value ?? '-'}|key=${keyIds.slice().sort().join(',')}`,
        decision: `${result.answerType ?? 'unsure'}/${result.timeIntent ?? 'unsure'}`,
        correct: expect ? (!expect.answerType || expect.answerType.includes(result.answerType)) && (!expect.timeIntent || expect.timeIntent.includes(result.timeIntent)) && (expect.selects ?? []).every(id => r.selected.some(s => s.id === id)) : null,
        confident: result.answerType !== null && result.timeIntent !== null, error: null,
        confidence: { answerType: r.answerType.confidence, timeIntent: r.timeIntent.confidence }, latencies, calls })
    }
  }
  // L175: a step that failed on a rate limit even after the retries was not judged (it says nothing about the model's answer)
  for (const r of records) if (r.error && (lastRateLimited || r.error === 'rate_limited')) r.notJudged = true
  return records
}

// ---- the run ---------------------------------------------------------------------------------------------------------------------------------
/**
 * runComparison({ providers, graph, scenarios?, variants?, only?, maxCalls?, timeoutMs?, pauseMs?, sleep?, onGroup? })
 * providers: [{ name, client, thresholds? }]. graph: the seed graph (OntologyStore.readGraph() shape / graph.json).
 * Stops before a group when its worst case would pass the cap; the client also refuses past the cap (counted as capped).
 */
export async function runComparison({ providers, graph, scenarios = COMPARE_SCENARIOS, variants = DEFAULT_VARIANTS, only = null, maxCalls = DEFAULT_MAX_CALLS,
  timeoutMs = DEFAULT_COMPARE_TIMEOUT_MS, pauseMs = 0, sleep = ms => new Promise(r => setTimeout(r, ms)), onGroup = null, clock, rpm = Infinity, retryWaits = RETRY_WAITS_MS, now = Date.now } = {}) {
  if (!Array.isArray(providers) || !providers.length) throw new TypeError('at least one provider is needed')
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1) throw new RangeError('maxCalls must be a positive integer')
  const gate = createEgressGate(modelDataPermissions({ runActive: true, memoryScope: { allows: () => true } }))
  const retrying = []
  const ready = providers.map(p => { assertCompareProvider(p); const guarded = retryingClient(gate.guardClient(p.client, ['run_text', 'memory_page']), { rpm, retryWaits, now, sleep }); retrying.push(guarded); return { ...p, guarded } })
  const graphs = graphStates(graph)
  const counter = { used: 0, max: maxCalls, capped: false }
  const groups = buildGroups({ scenarios, variants, only })
  const records = [], skippedGroups = []
  for (const group of groups) {
    const worst = (group.task === 'transition' ? 3 : group.task === 'dropped' ? 2 : 1) * ready.length
    if (counter.used + worst > maxCalls) { skippedGroups.push({ scenario: group.scenario.id, task: group.task, variant: group.variant }); continue }
    for (const provider of ready) {
      records.push(...await runOne({ group, provider, graphs, counter, timeoutMs, ...(clock ? { clock } : {}) }))
      if (pauseMs > 0) await sleep(pauseMs)
    }
    onGroup?.({ done: records.length, calls: counter.used })
  }
  const providerInfo = ready.map(p => ({ name: p.name, thresholds: decisionThresholds(p.thresholds), ...(p.combo ? { combo: p.combo } : {}), ...(p.thresholdOverride !== undefined ? { thresholdOverride: p.thresholdOverride } : {}) }))
  const retries = retrying.reduce((n, c) => n + c.retries, 0)
  return { providers: providerInfo, variants, calls: counter.used, maxCalls, capped: counter.capped || skippedGroups.length > 0, skippedGroups, records, ...(retries ? { retries } : {}) }
}

// ---- metrics ---------------------------------------------------------------------------------------------------------------------------------
const rate = (hit, total) => (total > 0 ? { hit, total, rate: Math.round((hit / total) * 1000) / 1000 } : { hit: 0, total: 0, rate: null })

/** L150: per bar column: answered = not resting (confident) of the records without error; right among answered (records with an answer table); wrong suggestions = answered, wrong, and not "none". */
export function thresholdSummary(ok) {
  const answered = ok.filter(r => r.confident)
  const judged = answered.filter(r => r.correct !== null)
  return { answered: rate(answered.length, ok.length), rightOfAnswered: rate(judged.filter(r => r.correct).length, judged.length), wrongSuggestions: judged.filter(r => !r.correct && r.decision !== 'none').length }
}

export function computeMetrics(run) {
  const names = run.providers.map(p => p.name)
  const recs = run.records
  const by = (list, keyFn) => { const m = new Map(); for (const r of list) { const k = keyFn(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r) } return m }
  const perProvider = {}
  for (const name of names) {
    const mine = recs.filter(r => r.provider === name)
    const ok = mine.filter(r => !r.error)
    const expectful = ok.filter(r => r.correct !== null)
    const errorCodes = {}
    for (const r of mine.filter(x => x.error)) {
      const prev = Object.hasOwn(errorCodes, r.error) ? errorCodes[r.error] : 0
      Object.defineProperty(errorCodes, r.error, { value: prev + 1, enumerable: true, writable: true, configurable: true })
    }
    // order invariance: per (scenario, task) the answers of all non-error variants are identical
    const groups = [...by(ok, r => `${r.scenario}|${r.task}`).entries()].filter(([, rows]) => new Set(rows.map(r => r.variant)).size >= 2)
    const invariant = groups.filter(([, rows]) => new Set(rows.map(r => r.outcome)).size === 1)
    perProvider[name] = {
      records: mine.length, errors: mine.length - ok.length, errorCodes,
      ...(mine.some(r => r.notJudged) ? { notJudged: mine.filter(r => r.notJudged).length } : {}),
      overBar: rate(ok.filter(r => r.confident).length, ok.length),
      correct: rate(expectful.filter(r => r.correct).length, expectful.length),
      orderInvariant: { ...rate(invariant.length, groups.length), changed: groups.filter(g => !invariant.includes(g)).map(([k]) => k) },
      latencyMs: latencySummary(mine.flatMap(r => r.latencies)), calls: mine.reduce((n, r) => n + r.calls, 0),
      thresholds: run.providers.find(p => p.name === name).thresholds,
      ...(run.providers.find(p => p.name === name).thresholdOverride !== undefined ? { thresholdSummary: thresholdSummary(ok) } : {}),
    }
  }
  const agreement = { pairs: {}, all: rate(0, 0), allOrigOrderOnly: rate(0, 0) }
  const cells = [...by(recs.filter(r => !r.error), r => `${r.scenario}|${r.task}|${r.variant}`).entries()]
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    let hit = 0, total = 0
    for (const [, rows] of cells) {
      const a = rows.find(r => r.provider === names[i]), b = rows.find(r => r.provider === names[j])
      if (a && b) { total += 1; if (a.outcome === b.outcome) hit += 1 }
    }
    agreement.pairs[`${names[i]}~${names[j]}`] = rate(hit, total)
  }
  if (names.length >= 2) {
    const full = cells.filter(([, rows]) => names.every(n => rows.some(r => r.provider === n)))
    agreement.all = rate(full.filter(([, rows]) => new Set(rows.map(r => r.outcome)).size === 1).length, full.length)
    const orig = full.filter(([k]) => k.endsWith('|orig'))
    agreement.allOrigOrderOnly = rate(orig.filter(([, rows]) => new Set(rows.map(r => r.outcome)).size === 1).length, orig.length)
  }
  return { providers: perProvider, agreement, calls: run.calls, maxCalls: run.maxCalls, capped: run.capped, variants: run.variants, ...(run.retries ? { retries: run.retries } : {}) }
}

const pct = r => (r.rate === null ? '-' : `${Math.round(r.rate * 100)}% (${r.hit}/${r.total})`)
const ms = v => (v === null ? '-' : `${Math.round(v)}ms`)
export function formatMetricsTable(metrics) {
  const names = Object.keys(metrics.providers)
  const rows = [['지표', ...names]]
  const add = (label, fn) => rows.push([label, ...names.map(n => fn(metrics.providers[n]))])
  add('기록 수 / 오류', p => `${p.records} / ${p.errors}`)
  const anyNotJudged = names.some(n => metrics.providers[n].notJudged)
  if (anyNotJudged) add('판정 못함 (rate limit)', p => String(p.notJudged ?? 0))
  add('기준값 넘는 비율', p => pct(p.overBar))
  add('시나리오 정답 비율', p => pct(p.correct))
  add('순서 불변 비율', p => pct(p.orderInvariant))
  add('지연 p50 / p90', p => `${ms(p.latencyMs.p50)} / ${ms(p.latencyMs.p90)} (n=${p.latencyMs.n})`)
  add('호출 수', p => String(p.calls))
  const width = rows[0].map((_, c) => Math.max(...rows.map(r => [...r[c]].length)))
  const lines = rows.map(r => r.map((cell, c) => cell + ' '.repeat(width[c] - [...cell].length)).join('  ').trimEnd())
  lines.splice(1, 0, width.map(w => '-'.repeat(w)).join('  '))
  for (const [pair, v] of Object.entries(metrics.agreement.pairs)) lines.push(`같은 답 ${pair}: ${pct(v)}`)
  if (names.length >= 2) lines.push(`같은 답 전체 일치: ${pct(metrics.agreement.all)}; 원래 순서만: ${pct(metrics.agreement.allOrigOrderOnly)}`)
  const barNames = names.filter(n => metrics.providers[n].thresholdSummary)
  if (barNames.length) {
    lines.push('기준값별 요약 (답한 비율 = 쉬지 않은 비율; 틀린 제안 = 답했는데 정답표와 다르고 "제안 없음"이 아님):')
    for (const n of barNames) { const t = metrics.providers[n].thresholdSummary; lines.push(`  ${n}: 답한 비율 ${pct(t.answered)}; 답한 것 중 맞은 비율 ${pct(t.rightOfAnswered)}; 틀린 제안 ${t.wrongSuggestions}건`) }
  }
  if (anyNotJudged) lines.push(`판정 못함 ${names.map(n => `${n} ${metrics.providers[n].notJudged ?? 0}건`).join(', ')} (재시도 후에도 rate limit; not_judged: 정답률·기준값 비율의 분모에서 뺌)`)
  lines.push(`호출 ${metrics.calls}/${metrics.maxCalls}${metrics.retries ? ` (재시도 ${metrics.retries}회 별도)` : ''}${metrics.capped ? ' (상한에 걸려 일부 건너뜀)' : ''}; 순서 판: ${metrics.variants.join(',')}`)
  return lines
}

/** L130: one line per (sentence, order) with each column's decision and whether it matched the answer table; for the measured-sentence run (--live). */
export function formatScenarioTable(run) {
  const names = run.providers.map(p => p.name)
  const rows = [['문장', ...names]]
  const isRow = r => r.task === 'transition' || r.task === 'fact' || r.task === 'create' || r.task === 'dropped'
  const ids = [...new Set(run.records.filter(isRow).map(r => r.scenario))]
  const confText = v => (Number.isFinite(v) ? v.toFixed(2) : '-')
  for (const id of ids) for (const variant of run.variants) {
    const cell = name => {
      const r = run.records.find(x => x.scenario === id && isRow(x) && x.variant === variant && x.provider === name)
      if (!r) return '-'
      const c = r.task === 'dropped' ? ` part ${confText(r.confidence?.part)}${r.confidence?.inside != null ? ` inside ${confText(r.confidence.inside)}` : ''}` : r.task === 'create' ? ` st ${r.values?.statement ?? '-'} ${r.confidence?.statement?.toFixed?.(2) ?? '-'} sub ${r.values?.subject ?? '-'} ${r.confidence?.subject?.toFixed?.(2) ?? '-'}` : r.task === 'fact' ? ` kind ${r.confidence?.kind?.toFixed?.(2) ?? '-'}${r.confidence?.target != null ? ` target ${r.confidence.target.toFixed(2)}` : ''}` : r.confidence?.plan != null ? ` plan ${r.confidence.plan.toFixed(2)}` : ''
      return `${r.notJudged ? 'not_judged' : r.error ? `error:${r.error}` : r.decision}${c} ${r.correct === null ? '' : r.correct ? 'O' : 'X'}`.trim()
    }
    rows.push([`${id}/${variant}`, ...names.map(cell)])
    // L144: the top 3 options of every choice question of the part / dropped steps with their probabilities (where the probability splits)
    const topOf = name => run.records.find(x => x.scenario === id && (x.task === 'structure' || x.task === 'dropped' || x.task === 'create' || x.task === 'fact') && x.variant === variant && x.provider === name && x.top && Object.keys(x.top).length)
    if (names.some(topOf)) rows.push([`${id}/${variant} 선택지`, ...names.map(name => { const r = topOf(name); return r ? Object.entries(r.top).map(([question, list]) => `${question}: ${list.join(', ')}`).join(' | ') : '-' })])
    // L142: the structure step of a change sentence (which part, with what confidence; the replacement when it was asked)
    const structureOf = name => run.records.find(x => x.scenario === id && x.task === 'structure' && x.variant === variant && x.provider === name)
    if (names.some(structureOf)) rows.push([`${id}/${variant} 구조`, ...names.map(name => {
      const r = structureOf(name)
      if (!r) return '-'
      const repl = r.confidence?.replacement != null ? ` repl ${(r.outcome ?? '').split('|repl=')[1] ?? '-'} ${confText(r.confidence.replacement)}` : ''
      return `${r.error ? `error:${r.error}` : r.decision} ${r.error ? '' : `part ${(r.outcome ?? '').split('|repl=')[0].replace('part=', '')} ${confText(r.confidence?.part)}${r.confidence?.inside != null ? ` inside ${r.inside ?? '-'} ${confText(r.confidence.inside)}` : ''}${repl}`} ${r.correct === null ? '' : r.correct ? 'O' : 'X'}`.replace(/\s+/g, ' ').trim()
    })])
  }
  const width = rows[0].map((_, c) => Math.max(...rows.map(r => [...r[c]].length)))
  const lines = rows.map(r => r.map((cell, c) => cell + ' '.repeat(width[c] - [...cell].length)).join('  ').trimEnd())
  lines.splice(1, 0, width.map(w => '-'.repeat(w)).join('  '))
  return lines
}

/** Throws when any secret value appears in the text about to be printed or written. Secrets shorter than 8 characters are ignored. */
export function assertNoSecrets(text, secrets) {
  const body = typeof text === 'string' ? text : (JSON.stringify(text) ?? '')
  for (const secret of Array.isArray(secrets) ? secrets : []) {
    if (typeof secret !== 'string' || secret.length < 8) continue
    const escaped = JSON.stringify(secret).slice(1, -1)
    if (body.includes(secret) || (escaped !== secret && body.includes(escaped))) {
      throw new Error('refusing to output: a credential value appears in the result')
    }
  }
  return body
}

// ---- dry: build the requests, send nothing ----------------------------------------------------------------------------------------------------
const catalogLines = request => {
  const text = JSON.stringify(request.input ?? '')
  const at = text.indexOf('Catalog:\\n')
  if (at < 0) return []
  return text.slice(at + 'Catalog:\\n'.length).split('\\nMessage:')[0].split('\\n').map(line => line.replace(/^#\d+ \| /, ''))
}
/** A client that answers from the scenario's answer table (never the network), so the whole chain (transition, structure) is built. */
export function dryAnswerClient(scenario, log) {
  const t = scenario.expect?.transition, s = scenario.expect?.structure, c = scenario.expect?.context
  const choiceOf = (q, wanted) => {
    const values = q.choices.map(x => x.value)
    const value = values.includes(wanted) ? wanted : values[0]
    return { type: 'choice', choice: value, confidence: 0.99, probabilities: [value, ...values.filter(v => v !== value)].map(v => ({ value: v, probability: v === value ? 0.99 : 0.01 / Math.max(1, values.length - 1) })) }
  }
  return {
    async decide(request) {
      log.push(request)
      const answers = Object.create(null)
      for (const q of request.questions) {
        if (q.type === 'predicate') { const at = /^rel_(\d+)$/.exec(q.name); answers[q.name] = { type: 'predicate', probability: at && catalogLines(request)[Number(at[1])]?.includes('회사 서버 ·') ? 0.9 : 0.1 }; continue }
        if (q.type === 'score') { answers[q.name] = { type: 'score', score: 0, confidence: 0.5, probabilities: [{ value: 0, probability: 0.5 }] }; continue }
        const kindWanted = t?.partial ? 'partial' : t?.status?.includes('needs_reasoning') ? 'changed' : t?.to === 'present' ? 'completed' : t?.cancelled ? 'cancelled' : 'none'
        const planWanted = t?.itemId || t?.partial || t?.to ? q.choices.find(x => x.value !== 'no listed plan')?.value : 'no listed plan'
        const f = scenario.expect?.fact
        const labelWanted = f?.label ? wantedIn(f.label, q.choices) : undefined
        const cr = scenario.expect?.create
        const wantedMap = { statement: cr?.statement ?? 'neither', subject: (cr?.subject ? wantedIn(cr.subject, q.choices) ?? namesOf(cr.subject)[0] : undefined) ?? CREATE_NONE, membrain_fact_kind: f?.status?.includes('fact') ? (f.changed && q.choices.some(x => x.value === 'changed') ? 'changed' : 'fact') : 'other', membrain_fact_target: labelWanted ?? '목록에 없음', plan: planWanted, transition_kind: kindWanted, plan_part: s?.from, plan_part_inside: q.choices.find(x => x.value.startsWith('All of "'))?.value, membrain_create_dropped: (scenario.expect?.dropped?.label ? wantedIn(scenario.expect.dropped.label, q.choices) ?? namesOf(scenario.expect.dropped.label)[0] : undefined) ?? '빠지는 것 없음', membrain_create_dropped_inside: q.choices.find(x => x.value.startsWith('All of "'))?.value, replacement: s?.to ?? (q.choices.some(x => x.value === CONCEPT_NONE_NEW) ? CONCEPT_NONE_NEW : CONCEPT_NONE), answer_type: c?.answerType?.[0], time_intent: c?.timeIntent?.[0] }
        const wanted = Object.hasOwn(wantedMap, q.name) ? wantedMap[q.name] : undefined
        answers[q.name] = choiceOf(q, wanted)
      }
      return { answers, model: 'dry', usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0 }, latencyMs: 0 }
    },
  }
}

/** A client that answers every request from the answer table of the scenario whose sentence it carries (for tests and rehearsals; never the network). */
export function oracleClient(scenarios = COMPARE_SCENARIOS, { latencyMs = () => 0, log = [] } = {}) {
  return { async decide(request) {
    const body = JSON.stringify(request.input)
    const scenario = scenarios.find(s => body.includes(JSON.stringify(s.message).slice(1, -1)))
    if (!scenario) throw new DecisionError('invalid_request', 'oracle: no scenario sentence in the request')
    const out = await dryAnswerClient(scenario, log).decide(request)
    return { ...out, latencyMs: latencyMs(request) }
  } }
}

/** dryRun({ graph, scenarios?, variants?, only?, providers? }) → { groups, requests, byGroup[], estimate }; sends nothing and needs no key. */
export async function dryRun({ graph, scenarios = COMPARE_SCENARIOS, variants = DEFAULT_VARIANTS, only = null, providerNames = ['provider'], combos = null, recent = [], thresholdColumns = 1 } = {}) {
  const graphs = graphStates(graph)
  const out = []
  const comboList = combos ? expandCombos([{ name: 'dry' }], { combos, recent }) : [null]
  for (const combo of comboList) for (const group of buildGroups({ scenarios, variants, only })) {
    const log = []
    const provider = { name: 'dry', client: dryAnswerClient(group.scenario, log), thresholds: {}, ...(combo ? { combo: combo.combo, richSummary: combo.richSummary, ...(combo.planQuestion ? { planQuestion: true } : {}), ...(combo.structureQuestion ? { structureQuestion: true } : {}), ...(combo.replace ? { replace: true } : {}), ...(combo.partialStep ? { partialStep: true } : {}), ...(combo.factTargets ? { factTargets: true } : {}), ...(combo.changeFact ? { changeFact: true } : {}), ...(combo.subjectDetail ? { subjectDetail: true } : {}), ...(combo.recent ? { recent: combo.recent } : {}) } : {}) }
    const gate = createEgressGate(modelDataPermissions({ runActive: true, memoryScope: { allows: () => true } }))
    provider.guarded = gate.guardClient(provider.client, ['run_text', 'memory_page'])
    const counter = { used: 0, max: 1000, capped: false }
    await runOne({ group, provider, graphs, counter })
    out.push({ scenario: group.scenario.id, task: group.task, variant: group.variant, ...(combo ? { combo: combo.combo } : {}), requests: log.length,
      questions: log.map(r => r.questions.length), firstChoices: log.map(r => { const q = r.questions.find(x => x.type === 'choice'); return q ? q.choices.slice(0, 2).map(x => x.value) : [] }),
      inputChars: log.map(r => JSON.stringify(r.input).length),
      // L147: the create task's subject question as sent (cause view: option list and descriptions)
      ...(group.task === 'create' ? { subjectQuestion: log.flatMap(r => r.questions.filter(x => x.name === 'subject').map(x => ({ question: x.instructions ?? null, options: x.choices.map(o => ({ value: o.value, description: o.description ?? null })) }))) } : {}),
      ...(combo && group.task === 'transition' ? { planSummaries: openPlansOf(graphs[group.scenario.graph], { rich: combo.richSummary }).map(item => item.summary) } : {}) })
  }
  const estimate = estimateCalls({ scenarios, variants, providers: providerNames.length * (combos ? combos.length : 1), columns: providerNames.length * (combos ? combos.length : 1) * thresholdColumns, only })
  return { dry: true, byGroup: out, requestsBuiltPerProvider: out.reduce((n, g) => n + g.requests, 0) / (combos ? combos.length : 1), estimate }
}

// ---- round m (L171): --live-screen, the screen -> code -> data walk (planScreenContext) on an evaluation set -------------------------------------
// A case: { id, text, area, elements[], code[{ file, symbol }], data[{ endpoint, module, table }], needsRuntime } (the evaluation set stays outside the repository; Main passes the file).
// The walk is asked as the app asks it (planScreenContext) with the map (a file made by scripts/egdesk-screen-map.mjs), an optional screen snapshot and database description.
// Scoring is mechanical and rough (an expected element is a human description, not a map id): see scoreScreenCase.
export const SCREEN_MAX_CALLS_PER_CASE = 3 // one request per step: area, element, code_data
export const SCREEN_MAX_CALLS_PER_CASE_TWO_STEP = 4 // L217: file, area, element, code_data

const lower = value => String(value ?? '').toLowerCase()
const fileMatches = (expected, got) => { const a = String(expected ?? ''), b = String(got ?? ''); return !!a && !!b && (a === b || a.endsWith('/' + b) || b.endsWith('/' + a)) }
const ratio = (hit, total) => (total > 0 ? Math.round((hit / total) * 1000) / 1000 : null)

/**
 * scoreScreenCase(result, expected, { map? }) → { areaHit, none, elements: { recall, precision }, files: {...}, tables: {...}, steps, ms }
 * - areaHit: a picked screen area (a) is drawn by a function an expected code entry names, or (b) holds an element file that an expected code entry names with that function, or a picked window/panel
 *   is named inside an expected element text. A case that expects nothing (no elements, code or data) is a hit when the walk picked nothing (none: true).
 * - elements: a picked element is right when an expected element text names its testid or label, or its function; an expected element is found when a picked one names it. recall = found / expected; precision = right / picked.
 * - files: unique picked code files against the expected code files (path suffix match); tables: picked table names against the expected data tables.
 * recall and precision are null when their denominator is 0.
 */
export function scoreScreenCase(result, expected = {}) {
  const picked = result?.picked ?? null
  const expEls = (Array.isArray(expected.elements) ? expected.elements : []).map(lower)
  const expCode = Array.isArray(expected.code) ? expected.code : []
  const expTables = [...new Set((Array.isArray(expected.data) ? expected.data : []).map(d => lower(d?.table)).filter(Boolean))]
  const expFiles = [...new Set(expCode.map(c => c?.file).filter(Boolean))]
  const none = !picked || (!picked.area.length)
  const nothingExpected = !expEls.length && !expCode.length && !(Array.isArray(expected.data) && expected.data.length)
  const symbols = expCode.map(c => lower(c?.symbol))
  const areaNames = picked ? picked.area.map(a => lower(a.label)) : []
  const areaRoots = picked ? picked.area.map(a => lower(a.root)) : [] // L174: an area is named by its labels now; its drawing function rides in root
  let areaHit = nothingExpected ? none : false
  if (picked && !nothingExpected) {
    const root = label => lower(label.replace(/^screen area: /, '').replace(/ \(visible now\)$/, ''))
    const viaCode = areaNames.some((label, i) => label.startsWith('screen area: ') && symbols.some(sym => { const name = sym.replace(/[^\w$].*$/, ''); return name.length > 2 && (areaRoots[i] || root(label)) === name }))
    const viaWindow = picked.area.some((a, i) => {
      if (!(a.type === 'window' || a.type === 'panel' || areaNames[i].startsWith('visible '))) return false
      const name = areaNames[i].replace(/^visible (window|panel): /, '').replace(/^(panel|.* window)( "|$)/, '').replace(/ \(.*$/, '').replace(/"/g, '').trim()
      return Boolean(name) && expEls.some(e => e.includes(name))
    })
    const viaElement = picked.elements.some(el => expEls.some(e => (el.testid && e.includes(lower(el.testid))) || (el.label && el.label.length > 3 && e.includes(lower(el.label)))))
    areaHit = viaCode || viaWindow || viaElement
  }
  const els = picked?.elements ?? []
  const elementRight = els.filter(el => expEls.some(e => (el.testid && e.includes(lower(el.testid))) || (el.label && el.label.length > 3 && e.includes(lower(el.label)))))
  const elementFound = expEls.filter(e => els.some(el => (el.testid && e.includes(lower(el.testid))) || (el.label && el.label.length > 3 && e.includes(lower(el.label)))))
  const pickedFiles = [...new Set((picked?.code ?? []).map(c => c.file))]
  const filesRight = pickedFiles.filter(file => expFiles.some(e => fileMatches(e, file)))
  const filesFound = expFiles.filter(e => pickedFiles.some(file => fileMatches(e, file)))
  const pickedTables = [...new Set((picked?.data ?? []).filter(d => d.kind === 'table').map(d => lower(String(d.id).split('#').pop())))]
  const tablesRight = pickedTables.filter(t => expTables.includes(t))
  const tablesFound = expTables.filter(t => pickedTables.includes(t))
  // L179 (columns added beside the old ones): areaFile = a picked area's elements sit in an expected code file; elementCode = a picked element's file and function overlap an expected code entry.
  const symName = v => lower(v).replace(/[^\w$].*$/, '')
  const codeMatchesEl = (c, el) => fileMatches(c?.file, el.file) && !!symName(c?.symbol) && [el.fn, ...(el.fnChain ?? [])].some(fn => lower(fn) === symName(c.symbol))
  const areaFile = nothingExpected ? none : !!picked && picked.area.some(a => (a.files ?? []).some(file => expFiles.some(e => fileMatches(e, file))))
  const elCodeRight = els.filter(el => expCode.some(c => codeMatchesEl(c, el)))
  const elCodeFound = expCode.filter(c => els.some(el => codeMatchesEl(c, el)))
  return {
    areaHit, none, areaFile,
    elementCode: { recall: ratio(elCodeFound.length, expCode.length), precision: ratio(elCodeRight.length, els.length) },
    elements: { recall: ratio(elementFound.length, expEls.length), precision: ratio(elementRight.length, els.length), expected: expEls.length, picked: els.length },
    files: { recall: ratio(filesFound.length, expFiles.length), precision: ratio(filesRight.length, pickedFiles.length), expected: expFiles.length, picked: pickedFiles.length },
    tables: { recall: ratio(tablesFound.length, expTables.length), precision: ratio(tablesRight.length, pickedTables.length), expected: expTables.length, picked: pickedTables.length },
    steps: result?.steps?.length ?? 0, ms: result?.elapsedMs ?? null, options: optionCounts(result?.steps),
  }
}

/** L174: how many choices each step offered: { area, element, code_data } (element and code_data: the largest question of the step). null when the step did not run. */
export function optionCounts(steps) {
  const out = { area: null, element: null, code_data: null }
  for (const s of Array.isArray(steps) ? steps : []) if (Object.hasOwn(out, s?.step)) out[s.step] = Array.isArray(s.options) ? Math.max(0, ...s.options) : Number.isFinite(s.options) ? s.options : null
  return out
}
const meanOf = values => { const v = values.filter(Number.isFinite); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 1000) / 1000 : null }

/**
 * runScreenEval({ providers, cases, map, snapshot?, db?, maxCalls?, timeoutMs?, budgetMs?, clock? }) → { providers, calls, maxCalls, capped, skippedCases, records }
 * One record per (case, provider): { case, provider, status, stopped, error, picked, score }. Each provider asks through the shared gate (run_text). A case that could pass the call cap is skipped, not sent.
 */
export async function runScreenEval({ providers, cases, map, snapshot = null, db = null, maxCalls = DEFAULT_MAX_CALLS, timeoutMs = DEFAULT_COMPARE_TIMEOUT_MS, budgetMs, clock, twoStep = false, areaCode = false, rpm = Infinity, retryWaits = RETRY_WAITS_MS, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  if (!Array.isArray(providers) || !providers.length) throw new TypeError('at least one provider is needed')
  if (!Array.isArray(cases) || !cases.length) throw new TypeError('at least one case is needed')
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1) throw new RangeError('maxCalls must be a positive integer')
  const gate = createEgressGate(modelDataPermissions({ runActive: true, memoryScope: { allows: () => true } }))
  const ready = providers.map(p => { assertCompareProvider(p); return { ...p, guarded: retryingClient(gate.guardClient(p.client, ['run_text']), { rpm, retryWaits, now, sleep }) } })
  let used = 0
  const records = [], skippedCases = []
  for (const c of cases) {
    if (used + (twoStep ? SCREEN_MAX_CALLS_PER_CASE_TWO_STEP : SCREEN_MAX_CALLS_PER_CASE) * ready.length > maxCalls) { skippedCases.push(c.id); continue }
    for (const provider of ready) {
      provider.guarded.lastFailureRateLimited = false
      const counting = { async decide(request) { used++; return provider.guarded.decide(request) } }
      const result = await planScreenContext({ message: c.text, snapshot, map, db, client: counting, thresholds: provider.thresholds, timeoutMs, ...(budgetMs ? { budgetMs } : {}), ...(clock ? { clock } : {}), ...(twoStep ? { twoStep: true } : {}), ...(areaCode ? { areaCode: true } : {}) })
      const error = result.reason && result.status !== 'none' ? result.reason : null
      // L175: a walk that fell back on a rate limit (even after the retries) was not judged
      const notJudged = error !== null && result.status === 'fallback' && (error === 'rate_limited' || provider.guarded.lastFailureRateLimited)
      records.push({ case: c.id, provider: provider.name, status: result.status, stopped: result.stopped ?? null, error, picked: result.picked, score: scoreScreenCase(result, c), needsRuntime: c.needsRuntime === true, ...(notJudged ? { notJudged: true } : {}) })
    }
  }
  const retries = ready.reduce((n, p) => n + p.guarded.retries, 0)
  return { providers: ready.map(p => ({ name: p.name, thresholds: decisionThresholds(p.thresholds) })), calls: used, maxCalls, capped: skippedCases.length > 0, skippedCases, records, ...(retries ? { retries } : {}) }
}

/** metricsScreen(run) → per provider: cases, areaHit rate, mean recall and precision of elements, code files and tables, mean steps, mean and p90 ms, status counts. */
export function metricsScreen(run) {
  const out = {}
  for (const p of run.providers) {
    const mine = run.records.filter(r => r.provider === p.name)
    const ok = mine.filter(r => !r.error)
    const status = {}
    for (const r of mine) {
      const prev = Object.hasOwn(status, r.status) ? status[r.status] : 0
      Object.defineProperty(status, r.status, { value: prev + 1, enumerable: true, writable: true, configurable: true })
    }
    out[p.name] = {
      cases: mine.length, answered: ok.length, status,
      ...(mine.some(r => r.notJudged) ? { notJudged: mine.filter(r => r.notJudged).length } : {}),
      areaHit: rate(ok.filter(r => r.score.areaHit).length, ok.length),
      areaFile: rate(ok.filter(r => r.score.areaFile).length, ok.length),
      elementCode: { recall: meanOf(ok.map(r => r.score.elementCode?.recall)), precision: meanOf(ok.map(r => r.score.elementCode?.precision)) },
      elements: { recall: meanOf(ok.map(r => r.score.elements.recall)), precision: meanOf(ok.map(r => r.score.elements.precision)) },
      files: { recall: meanOf(ok.map(r => r.score.files.recall)), precision: meanOf(ok.map(r => r.score.files.precision)) },
      tables: { recall: meanOf(ok.map(r => r.score.tables.recall)), precision: meanOf(ok.map(r => r.score.tables.precision)) },
      steps: meanOf(ok.map(r => r.score.steps)), options: { area: meanOf(ok.map(r => r.score.options?.area)), element: meanOf(ok.map(r => r.score.options?.element)), code_data: meanOf(ok.map(r => r.score.options?.code_data)) },
      ms: { mean: meanOf(ok.map(r => r.score.ms)), ...latencySummary(ok.map(r => r.score.ms)) },
    }
  }
  return out
}

export function formatScreenTable(metrics) {
  const f = v => (v === null || v === undefined ? '-' : String(v))
  const lines = ['provider | cases | area hit | area file hit | elem R/P | elem code R/P | file R/P | table R/P | steps | options area/elem/code | ms mean / p50 / p90']
  for (const [name, m] of Object.entries(metrics)) {
    lines.push(`${name} | ${m.cases} (answered ${m.answered}${m.notJudged ? `, not_judged ${m.notJudged}` : ''}) | ${m.areaHit.hit}/${m.areaHit.total} | ${m.areaFile.hit}/${m.areaFile.total} | ${f(m.elements.recall)}/${f(m.elements.precision)} | ${f(m.elementCode.recall)}/${f(m.elementCode.precision)} | ${f(m.files.recall)}/${f(m.files.precision)} | ${f(m.tables.recall)}/${f(m.tables.precision)} | ${f(m.steps)} | ${f(m.options?.area)}/${f(m.options?.element)}/${f(m.options?.code_data)} | ${f(m.ms.mean)} / ${f(m.ms.p50)} / ${f(m.ms.p90)}`)
  }
  const nj = Object.entries(metrics).filter(([, m]) => m.notJudged)
  if (nj.length) lines.push(`판정 못함 ${nj.map(([name, m]) => `${name} ${m.notJudged}건`).join(', ')} (재시도 후에도 rate limit; not_judged: area hit·recall·precision 평균의 분모에서 뺌)`)
  return lines
}

/** A client that builds every request and answers each choice with its first option that is not the 'none' exit (nothing is sent). */
export function dryScreenClient(log = []) {
  return { async decide(request) {
    log.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) {
      const values = q.choices.map(c => c.value)
      const value = values[1] ?? values[0]
      answers[q.name] = { type: 'choice', choice: value, confidence: 0.99, probabilities: [value, ...values.filter(v => v !== value)].slice(0, 3).map(v => ({ value: v, probability: v === value ? 0.99 : 0.005 })) }
    }
    return { answers, model: 'dry', usage: { inputTokens: 0, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 0 }, latencyMs: 0 }
  } }
}

/** dryScreenEval({ cases, map, snapshot?, db? }) → { cases, requests, byCase[{ case, steps, requests, questions }], estimate }; sends nothing and needs no key. */
export async function dryScreenEval({ cases, map, snapshot = null, db = null, twoStep = false, areaCode = false } = {}) {
  const byCase = []
  let requests = 0
  for (const c of cases) {
    const log = []
    const result = await planScreenContext({ message: c.text, snapshot, map, db, client: dryScreenClient(log), ...(twoStep ? { twoStep: true } : {}), ...(areaCode ? { areaCode: true } : {}) })
    requests += log.length
    byCase.push({ case: c.id, status: result.status, steps: result.steps.map(s => s.step), requests: log.length, questions: log.map(r => r.questions.length), options: optionCounts(result.steps) })
  }
  return { cases: cases.length, requests, byCase, estimate: twoStep ? { expected: cases.length * 4, max: cases.length * SCREEN_MAX_CALLS_PER_CASE_TWO_STEP } : { expected: cases.length * 3, max: cases.length * SCREEN_MAX_CALLS_PER_CASE } }
}
