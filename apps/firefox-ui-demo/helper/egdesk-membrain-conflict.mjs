import { choiceQuestion, compactText, decisionThresholds, readChoice, tableOptions } from './egdesk-decision-questions.mjs'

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
export const CONFLICT_QUESTION = 'The Message states a value for a thing. The knowledge base already holds the earlier recorded value(s) listed below for the same thing. Does the Message replace the earlier value (the same property now has a newer value, so the earlier one is out of date), add to it (it is a further, separate fact that both stand), or conflict with it so that it cannot be decided from the Message and the record which one is right? Judge the meaning, not the wording.'
export const CONFLICT_OPTIONS = Object.freeze({
  [CONFLICT_REPLACE]: 'The Message gives a newer value of the same property; the earlier value is out of date now.',
  [CONFLICT_ADD]: 'The Message states another fact about the thing; the earlier value still stands next to it.',
  [CONFLICT_CONFLICT]: 'The Message and the earlier value contradict each other and nothing in them shows which one is right.',
})

/**
 * priorFacts(graph, aboutId, scope) → [{ id, value, at, source, confirmedByPerson }] the current recorded values about the same thing and the same scope, oldest first.
 * Facts only (type 'fact', about === aboutId, same scope), never a value already superseded. A fact whose record was not made by an automatic write
 * (the person confirmed it, an import, or no change-log row) counts as confirmed by the person: it is never replaced.
 */
export function priorFacts(graph, aboutId, scope = null) {
  if (!graph || typeof aboutId !== 'string' || !aboutId) return []
  const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : []
  const rowOf = id => log.find(row => !row?.revertedAt && Array.isArray(row?.added) && row.added.some(item => item?.collection === 'nodes' && item.key === id))
  const sameScope = node => (scope ? node.scope?.agentProfileId === scope.profileId || node.scope?.agentProfileId === scope.agentProfileId : node.scope == null)
  const out = []
  for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
    if (node?.type !== 'fact' || node.about !== aboutId || node.supersededBy || typeof node.value !== 'string' || !node.value.trim() || !sameScope(node)) continue
    const row = rowOf(node.id)
    const auto = row?.provenance?.auto === true && row.provenance.confirmedByPerson !== true
    out.push({ id: node.id, value: node.value.trim(), at: row?.at ?? null, source: row ? { changeId: row.changeId, at: row.at ?? null, auto } : { changeId: null, at: null, auto: false }, confirmedByPerson: !auto })
  }
  return out.slice(-CONFLICT_MAX_PRIORS)
}

/** The decision model reads the new statement and the earlier values with their dates (context for the judgment, never to record). */
export function conflictInput(message, priors) {
  const lines = priors.map((item, index) => `${index + 1}. ${item.at ? `(${String(item.at).slice(0, 10)}) ` : ''}${compactText(item.value, CONFLICT_VALUE_CHARS)}`)
  return `Message:\n${String(message || '').trim()}\n\nEarlier recorded value(s) of the same thing, oldest first:\n${lines.join('\n')}`
}

/**
 * planConflict({ graph, aboutId, scope?, message, client, thresholds?, timeoutMs?, signal? })
 * → { mode: 'add'|'replace'|'conflict', priors, receipt? }
 * No earlier value of the same thing: 'add' and NO decision call. One choice question otherwise. A person-confirmed earlier value is never replaced: 'replace' becomes 'conflict'.
 * An answer under the bar means it cannot be decided: 'conflict'. A missing or failed answer is not a judgment: 'add' (the record is written as it is without the flag).
 */
export async function planConflict({ graph, aboutId, scope = null, message, client, thresholds: overrides, timeoutMs, signal } = {}) {
  const priors = priorFacts(graph, aboutId, scope)
  if (!priors.length || !client) return { mode: CONFLICT_ADD, priors: [] }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: conflictInput(message, priors), questions: [choiceQuestion('membrain_fact_conflict', CONFLICT_QUESTION, tableOptions(CONFLICT_OPTIONS))], timeoutMs, signal }) }
  catch { return { mode: CONFLICT_ADD, priors: [], receipt: { useCase: 'membrain.conflict', state: 'unreachable' } } }
  const read = readChoice(result?.answers, 'membrain_fact_conflict', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.conflict', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state === 'unknown') return { mode: CONFLICT_ADD, priors: [], receipt }
  if (read.state !== 'accepted') return { mode: CONFLICT_CONFLICT, priors, receipt }
  if (read.value === CONFLICT_ADD) return { mode: CONFLICT_ADD, priors: [], receipt }
  if (read.value === CONFLICT_REPLACE) return { mode: priors.some(item => item.confirmedByPerson) ? CONFLICT_CONFLICT : CONFLICT_REPLACE, priors, receipt }
  return { mode: CONFLICT_CONFLICT, priors, receipt }
}

/** The receipt line of a finished record, or null when the row has no conflict mark. */
export function conflictReceiptText(row, summary) {
  const mode = row?.provenance?.conflict
  if (mode === CONFLICT_REPLACE) return MEMBRAIN_CONFLICT_TEXT.replaced(summary)
  if (mode === CONFLICT_CONFLICT) return MEMBRAIN_CONFLICT_TEXT.conflict(summary)
  return null
}
