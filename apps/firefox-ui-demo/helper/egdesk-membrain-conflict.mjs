import { choiceQuestion, compactText, decisionThresholds, readChoice, tableOptions } from './egdesk-decision-questions.mjs'
import { isProhibitedRecord, prohibitedValueFactIds } from './egdesk-ontology-agent-scope.mjs'
import { isPutAwayNode } from './egdesk-memory-expiry.mjs'

// MemBrain's value conflict (round o, lane ONTOCONFLICT; flag EGDESK_MEMBRAIN_CONFLICT, default off; only with EGDESK_MEMBRAIN_AUTO).
// A newer observation wins, but the old value stays with its date and source ("was X until <date>"); when it cannot be decided, both stay and the conflict is
// marked with both sources; what the person confirmed is never replaced by an automatic record. Code decides facts only: the same thing (about id), the same
// scope, which record the person confirmed. Whether the new statement replaces, adds to or conflicts with the old value is the decision model's one question.
// Question name starts with 'membrain_fact' (the provider fallback rests this judgment with the other fact judgments).

// The one place of every new person-facing sentence of this flow (not approved yet: 승인 대기). The receipt shown under the answer.
export const MEMBRAIN_CONFLICT_TEXT = Object.freeze({
  replaced: summary => `새 값으로 바꿔 기록했습니다: ${summary}`,
  conflict: summary => `기존 기록과 달라 둘 다 남겼습니다: ${summary}`,
})

export const CONFLICT_REPLACE = 'replace'
export const CONFLICT_ADD = 'add'
export const CONFLICT_CONFLICT = 'conflict'
export const CONFLICT_MODES = Object.freeze([CONFLICT_REPLACE, CONFLICT_CONFLICT])
export const CONFLICT_MAX_PRIORS = 3
export const CONFLICT_VALUE_CHARS = 200
export const CONFLICT_TARGET_PRIOR_PREFIX = 'prior_'
export const CONFLICT_TARGET_ALL = 'all'
export const CONFLICT_TARGET_NONE = 'none'
export const CONFLICT_QUESTION = 'The Message states a value for a thing. The knowledge base already holds the earlier recorded value(s) listed below for the same thing. Does the Message replace the earlier value (the same property now has a newer value, so the earlier one is out of date), add to it (it is a further, separate fact that both stand), or conflict with it so that it cannot be decided from the Message and the record which one is right? Judge the meaning, not the wording.'
export const CONFLICT_OPTIONS = Object.freeze({
  [CONFLICT_REPLACE]: 'The Message gives a newer value of the same property; the earlier value is out of date now.',
  [CONFLICT_ADD]: 'The Message states another fact about the thing; the earlier value still stands next to it.',
  [CONFLICT_CONFLICT]: 'The Message and the earlier value contradict each other and nothing in them shows which one is right.',
})
export const CONFLICT_TARGET_QUESTION = 'Multiple earlier recorded values are listed above for the same thing. If the Message replaces or conflicts with an earlier value, which listed earlier value(s) state the SAME property as the Message? Choose a single numbered value when only that one is about the same property and the other listed value(s) state separate properties that still stand; choose "all" only when every listed earlier value is about the same property; choose "none" when none of the listed earlier values is about the same property as the Message. Judge the meaning, not the wording.'
export const CONFLICT_TARGET_ALL_DESC = 'The Message replaces or conflicts with ALL of the listed earlier values.'
export const CONFLICT_TARGET_NONE_DESC = 'None of the listed earlier values is about the same property as the Message.'

const safeString = value => (typeof value === 'string' ? value : '')
const safeDatePrefix = value => {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 10)
  return clean ? `(${clean}) ` : ''
}
const safeReadChoice = (answers, name, opts) => {
  const ans = answers && typeof answers === 'object' && Object.hasOwn(answers, name) ? answers[name] : null
  if (ans?.type !== 'choice' || !Array.isArray(ans.probabilities)) return { state: 'unknown', value: null, confidence: null, margin: null, ranked: [] }
  return readChoice({ [name]: ans }, name, opts)
}

export function conflictTargetOptions(priors) {
  const items = Array.isArray(priors) ? priors : []
  return [
    ...items.map((item, index) => ({
      value: `${CONFLICT_TARGET_PRIOR_PREFIX}${index + 1}`,
      description: `The Message replaces or conflicts ONLY with earlier value #${index + 1} (${compactText(safeString(item?.value), CONFLICT_VALUE_CHARS)}), while the other listed earlier value(s) state separate properties that still stand.`,
    })),
    { value: CONFLICT_TARGET_ALL, description: CONFLICT_TARGET_ALL_DESC },
    { value: CONFLICT_TARGET_NONE, description: CONFLICT_TARGET_NONE_DESC },
  ]
}

function resolveConflictTarget(priors, targetRead) {
  if (!targetRead || targetRead.state !== 'accepted') return { resolved: false, priors }
  if (targetRead.value === CONFLICT_TARGET_ALL) return { resolved: true, priors }
  if (targetRead.value === CONFLICT_TARGET_NONE) return { resolved: true, priors: [] }
  const index = priors.findIndex((_, i) => `${CONFLICT_TARGET_PRIOR_PREFIX}${i + 1}` === targetRead.value)
  if (index >= 0) return { resolved: true, priors: [priors[index]] }
  return { resolved: false, priors }
}

const conflictTokens = text => {
  const clean = safeString(text).normalize('NFKC').toLowerCase()
  const raw = clean.match(/[a-z0-9가-힣]{2,}/g) || []
  const out = new Set()
  for (const tok of raw) {
    out.add(tok)
    const stripped = tok.replace(/(?:에서는|으로는|에서도|으로도|이랑|에서|으로|까지|부터|한테|에게|처럼|보다|하고|입니다|이다|했다|한다|은|는|이|가|을|를|의|에|로|도|만|와|과|랑)$/, '')
    if (stripped.length >= 2) out.add(stripped)
  }
  return out
}

/**
 * priorFacts(graph, aboutId, scope, { message }?) → [{ id, value, at, source, confirmedByPerson }] the current recorded values about the same thing and the same scope, oldest first.
 * Facts only (type 'fact', about === aboutId, same scope), never a value already superseded. A fact whose record was not made by an automatic write
 * (the person confirmed it, an import, or no change-log row) counts as confirmed by the person: it is never replaced.
 * When more than CONFLICT_MAX_PRIORS active facts exist and message is provided, selects the most lexically relevant priors (tie-broken by recency) while preserving oldest-first order.
 */
export function priorFacts(graph, aboutId, scope = null, options = {}) {
  const { message = '' } = options && typeof options === 'object' ? options : {}
  if (!graph || typeof graph !== 'object' || typeof aboutId !== 'string' || !aboutId) return []
  const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : []
  const rowByNodeId = new Map()
  for (const row of log) {
    if (!row || row.revertedAt || !Array.isArray(row.added)) continue
    for (const item of row.added) {
      if (item?.collection === 'nodes' && typeof item.key === 'string' && !rowByNodeId.has(item.key)) rowByNodeId.set(item.key, row)
    }
  }
  const scopeId = scope && typeof scope === 'object'
    ? (typeof scope.agentProfileId === 'string' && scope.agentProfileId ? scope.agentProfileId
      : typeof scope.profileId === 'string' && scope.profileId ? scope.profileId : null)
    : null
  const sameScope = node => {
    if (scope != null) {
      if (!scopeId) return false
      return typeof node.scope?.agentProfileId === 'string' && node.scope.agentProfileId === scopeId
    }
    return node.scope == null
  }
  const isPersonProtected = node => node?.humanDecision === true || node?.protectedByHuman === true
    || (typeof node?.decisionOwner === 'string' && ['person', 'human', 'user'].includes(node.decisionOwner.trim().toLowerCase()))
  const blockedIds = new Set()
  for (const list of [graph.prohibitions, graph.tombstones, graph.doNotRemember, graph.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const r of list) {
      const id = typeof r === 'string' ? r.trim() : (r && typeof r === 'object' ? (r.factId ?? r.nodeId ?? r.targetId ?? r.id) : null)
      if (typeof id === 'string' && id.trim()) blockedIds.add(id.trim())
    }
  }
  for (const id of prohibitedValueFactIds(graph)) blockedIds.add(id)
  for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
    if (node && typeof node === 'object' && isProhibitedRecord(node) && typeof node.id === 'string' && node.id.trim()) blockedIds.add(node.id.trim())
  }
  if (blockedIds.has(aboutId)) return []
  const out = []
  const seenIds = new Set()
  for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
    if (!node || typeof node !== 'object' || node.type !== 'fact' || typeof node.id !== 'string' || !node.id.trim() || node.id === aboutId || seenIds.has(node.id)) continue
    const superseded = typeof node.supersededBy === 'string' && Boolean(node.supersededBy.trim()) && node.supersededBy !== node.id
    const status = typeof node.status === 'string' ? node.status.trim().toLowerCase() : ''
    if (node.about !== aboutId || superseded || status === 'retracted' || status === 'superseded' || isPutAwayNode(node) || isProhibitedRecord(node) || blockedIds.has(node.id) || blockedIds.has(node.about) || typeof node.value !== 'string' || !node.value.trim() || !sameScope(node)) continue
    seenIds.add(node.id)
    const row = rowByNodeId.get(node.id)
    const auto = !isPersonProtected(node) && row?.provenance?.auto === true && row.provenance.confirmedByPerson !== true
    out.push({ id: node.id, value: node.value.trim(), at: row?.at ?? null, source: row ? { changeId: row.changeId, at: row.at ?? null, auto } : { changeId: null, at: null, auto: false }, confirmedByPerson: !auto })
  }
  if (out.length <= CONFLICT_MAX_PRIORS || typeof message !== 'string' || !message.trim()) return out.slice(-CONFLICT_MAX_PRIORS)
  const msgTokens = conflictTokens(message)
  if (!msgTokens.size) return out.slice(-CONFLICT_MAX_PRIORS)
  const ranked = out.map((item, idx) => {
    const valTokens = conflictTokens(item.value)
    let score = 0
    for (const tok of msgTokens) {
      if (valTokens.has(tok)) score += tok.length >= 3 ? 3 : 2
      else if (tok.length >= 2 && item.value.normalize('NFKC').toLowerCase().includes(tok)) score += 1
    }
    return { item, idx, score }
  })
  const picked = ranked
    .sort((a, b) => (b.score - a.score) || (b.idx - a.idx))
    .slice(0, CONFLICT_MAX_PRIORS)
    .sort((a, b) => a.idx - b.idx)
    .map(entry => entry.item)
  return picked
}

/** The decision model reads the new statement and the earlier values with their dates (context for the judgment, never to record). */
export function conflictInput(message, priors) {
  const items = Array.isArray(priors) ? priors : []
  const lines = items.map((item, index) => `${index + 1}. ${safeDatePrefix(item?.at)}${compactText(safeString(item?.value), CONFLICT_VALUE_CHARS)}`)
  return `Message:\n${safeString(message).trim()}\n\nEarlier recorded value(s) of the same thing, oldest first:\n${lines.join('\n')}`
}

/**
 * planConflict({ graph, aboutId, scope?, message, client, thresholds?, timeoutMs?, signal? })
 * → { mode: 'add'|'replace'|'conflict', priors, receipt? }
 * No earlier value of the same thing: 'add' and NO decision call.
 * One earlier value: one choice question ('membrain_fact_conflict'), byte-identical to before.
 * Multiple earlier values: adds 'membrain_fact_conflict_target' in the same decide() call so only the matching earlier value(s) are replaced/conflicted;
 * an unresolved target never bulk-supersedes ('replace' becomes 'conflict'), 'none' becomes 'add' with [], and person-confirmed checks run only on the matched prior(s).
 * An answer under the bar means it cannot be decided: 'conflict'. A missing or failed answer is not a judgment: 'add' (the record is written as it is without the flag).
 */
export async function planConflict(options = {}) {
  const { graph, aboutId, scope = null, message, client, thresholds: overrides, timeoutMs, signal } = options && typeof options === 'object' ? options : {}
  const priors = priorFacts(graph, aboutId, scope, { message })
  if (!priors.length || typeof client?.decide !== 'function') return { mode: CONFLICT_ADD, priors: [] }
  const thresholds = decisionThresholds(overrides)
  const questions = [choiceQuestion('membrain_fact_conflict', CONFLICT_QUESTION, tableOptions(CONFLICT_OPTIONS))]
  if (priors.length > 1) {
    questions.push(choiceQuestion('membrain_fact_conflict_target', CONFLICT_TARGET_QUESTION, conflictTargetOptions(priors)))
  }
  let result
  try { result = await client.decide({ input: conflictInput(message, priors), questions, timeoutMs, signal }) }
  catch { return { mode: CONFLICT_ADD, priors: [], receipt: { useCase: 'membrain.conflict', state: 'unreachable' } } }
  const read = safeReadChoice(result?.answers, 'membrain_fact_conflict', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const targetRead = priors.length > 1
    ? safeReadChoice(result?.answers, 'membrain_fact_conflict_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    : null
  const receipt = {
    useCase: 'membrain.conflict',
    usage: result?.usage,
    value: read.value,
    confidence: read.confidence,
    state: read.state,
    ...(targetRead ? { target: { value: targetRead.value, confidence: targetRead.confidence, state: targetRead.state } } : {}),
  }
  if (read.state === 'unknown') return { mode: CONFLICT_ADD, priors: [], receipt }
  if (read.state !== 'accepted') {
    if (!targetRead) return { mode: CONFLICT_CONFLICT, priors, receipt }
    const scoped = resolveConflictTarget(priors, targetRead)
    if (scoped.resolved && !scoped.priors.length) return { mode: CONFLICT_ADD, priors: [], receipt }
    return { mode: CONFLICT_CONFLICT, priors: scoped.priors, receipt }
  }
  if (read.value === CONFLICT_ADD) return { mode: CONFLICT_ADD, priors: [], receipt }
  const scoped = targetRead ? resolveConflictTarget(priors, targetRead) : { resolved: true, priors }
  if (scoped.resolved && !scoped.priors.length) return { mode: CONFLICT_ADD, priors: [], receipt }
  if (read.value === CONFLICT_REPLACE) {
    if (!scoped.resolved) return { mode: CONFLICT_CONFLICT, priors: scoped.priors, receipt }
    return { mode: scoped.priors.some(item => item.confirmedByPerson) ? CONFLICT_CONFLICT : CONFLICT_REPLACE, priors: scoped.priors, receipt }
  }
  return { mode: CONFLICT_CONFLICT, priors: scoped.priors, receipt }
}

/** The receipt line of a finished record, or null when the row has no conflict mark. */
export function conflictReceiptText(row, summary) {
  const mode = row?.provenance?.conflict
  const clean = safeString(summary)
  if (mode === CONFLICT_REPLACE) return MEMBRAIN_CONFLICT_TEXT.replaced(clean)
  if (mode === CONFLICT_CONFLICT) return MEMBRAIN_CONFLICT_TEXT.conflict(clean)
  return null
}
