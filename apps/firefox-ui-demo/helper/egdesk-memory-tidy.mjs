// Memory upkeep (flag EGDESK_MEMORY_UPKEEP, default off): which facts code alone may put away. Pure; no engine, no decision model, no store.
import { isPersonConfirmedNode } from './egdesk-membrain-conflict-read.mjs'
import { isProhibitedRecord } from './egdesk-ontology-agent-scope.mjs'
import { isPutAwayNode } from './egdesk-memory-expiry.mjs'

// A record made just now can still be taken back under its answer; a doubled one is put away only after that.
export const DUPLICATE_MIN_AGE_MS = 86_400_000
const RULE_TYPES = new Set(['working_rule', 'person_state'])

const liveRowOf = (graph, id) => (Array.isArray(graph?.membrainLog) ? graph.membrainLog : []).find(row => row && !row.revertedAt && Array.isArray(row.added) && row.added.some(item => item?.collection === 'nodes' && item.key === id)) ?? null

/** A rule, a guideline or what a person is like: only the person's own words change one. One taken from a file says so itself (rule), because its row leaves the change log in time. */
export const isRuleFact = (graph, node) => RULE_TYPES.has(node?.type) || node?.rule === true || liveRowOf(graph, node?.id)?.provenance?.judged?.kind === 'guide'

export const isStandingFact = node => node?.type === 'fact' && !node.supersededBy && !isPutAwayNode(node) && !['expired', 'retracted', 'superseded'].includes(node.status) && !isProhibitedRecord(node)

/** Only a fact whose own change record says it was written automatically, that nobody confirmed, and that is no rule (rules: true lets one pass, for the person's own words). Without the record nobody can tell, so it stays. */
export function mayPutAway(graph, node, { rules = false } = {}) {
  return isStandingFact(node) && node.keptByPerson !== true && liveRowOf(graph, node.id)?.provenance?.auto === true && !isPersonConfirmedNode(graph, node) && (rules === true || !isRuleFact(graph, node))
}

const sameWords = value => value.normalize('NFC').replace(/\s+/g, ' ').trim()

/** duplicateFacts(graph, { nowMs }) -> [{ id, keptBy }]: the same words (layout aside, letters and signs as they are) about the same thing in the same hands with the same time. The confirmed one stays, else the oldest. */
export function duplicateFacts(graph, { nowMs = Date.now(), minAgeMs = DUPLICATE_MIN_AGE_MS } = {}) {
  const groups = new Map()
  for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    const about = node?.about ?? node?.subjectId
    if (!isStandingFact(node) || typeof about !== 'string' || typeof node.value !== 'string' || !node.value.trim()) continue
    const key = JSON.stringify([node.scope?.agentProfileId ?? null, about, sameWords(node.value), node.timeSlice ?? null, node.expiresAt ?? null])
    if (groups.has(key)) groups.get(key).push(node); else groups.set(key, [node])
  }
  const out = []
  for (const list of groups.values()) {
    if (list.length < 2) continue
    const keeper = list.find(node => !mayPutAway(graph, node)) ?? list[0]
    for (const node of list) {
      if (node === keeper || !mayPutAway(graph, node)) continue
      if (!(nowMs - Date.parse(liveRowOf(graph, node.id)?.at) >= minAgeMs)) continue
      // Relations of its own (a disagreement, a replaced value) say more than the words do.
      if ((graph.edges ?? []).some(edge => (edge?.source === node.id || edge?.target === node.id) && edge.relation !== 'about' && edge.relation !== 'discussed_at')) continue
      out.push({ id: node.id, keptBy: keeper.id })
    }
  }
  return out
}

/** Facts put away as a double whose other one is gone (forgotten facts stay out: they are prohibited). */
export function orphanedDuplicates(graph) {
  const ids = new Set((graph?.nodes ?? []).map(node => node?.id))
  return (graph?.nodes ?? []).filter(node => node?.status === 'shelved' && node.shelvedReason === 'duplicate' && !ids.has(node.shelvedKeptBy) && !isProhibitedRecord(node)).map(node => node.id)
}
