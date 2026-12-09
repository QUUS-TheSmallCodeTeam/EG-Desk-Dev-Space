// Reading remembered facts after a value conflict (round o, lane CONFLICTREAD; flag EGDESK_MEMBRAIN_CONFLICT, default off; off = nothing here is called).
// The writer (egdesk-membrain-conflict.mjs) records a replaced value as superseded and an undecidable disagreement as two facts joined by a contradicts relation.
// This is the reader side: what an engine turn is given. Code decides facts only (relations and flags on nodes), never words:
//   1. a fact that is superseded is left out, unless the person confirmed it (what the person confirmed is never hidden);
//   2. two facts that contradict each other are given together, each with its as-of time and source, marked as a disagreement;
//   3. the mark is an English note to the engine (not person-facing copy). It tells the engine not to pick a side.

export const CONFLICT_READ_NOTE = 'Disagreement between recorded facts: this fact and the fact(s) listed below contradict each other, and nothing recorded shows which one is right. Do not resolve it yourself and do not pick one: tell the person that the records disagree, give each with its time and source, and ask which one is right.'
export const CONFLICT_READ_VALUE_CHARS = 300
export const CONFLICT_READ_MAX_PARTNERS = 3

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const oneLine = (value, max) => { const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''; return text.length > max ? `${text.slice(0, max - 1)}…` : text }

/**
 * conflictReadView(graph) → { hidden: Set<id>, notes: Map<id, string> }
 * hidden: fact nodes that carry supersededBy and were not confirmed by the person. notes: for a fact in a contradicts relation (both sides still shown), the text to append.
 * A fact counts as confirmed by the person unless its change record says it was written automatically (same rule as the writer's priorFacts). Never throws.
 */
export function conflictReadView(graph) {
  const hidden = new Set(), notes = new Map()
  if (!record(graph)) return { hidden, notes }
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter(node => record(node) && node.type === 'fact' && typeof node.id === 'string')
  const byId = new Map(nodes.map(node => [node.id, node]))
  const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : []
  const rowByNodeId = new Map()
  for (const row of log) {
    if (!record(row) || row.revertedAt || !Array.isArray(row.added)) continue
    for (const item of row.added) {
      if (item?.collection === 'nodes' && typeof item.key === 'string' && !rowByNodeId.has(item.key)) rowByNodeId.set(item.key, row)
    }
  }
  const isPersonProtected = node => node?.humanDecision === true || node?.protectedByHuman === true || ['person', 'human', 'user'].includes(String(node?.decisionOwner ?? '').toLowerCase())
  const personSuperseded = new Set()
  for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
    if (record(edge) && edge.relation === 'supersedes' && edge.resolvedBy === 'person' && typeof edge.target === 'string') {
      personSuperseded.add(edge.target)
    }
  }
  const info = new Map()
  for (const node of nodes) {
    const row = rowByNodeId.get(node.id) ?? null
    const auto = !isPersonProtected(node) && row?.provenance?.auto === true && row.provenance.confirmedByPerson !== true
    info.set(node.id, { at: typeof row?.at === 'string' ? row.at : null, auto, changeId: typeof row?.changeId === 'string' ? row.changeId : null })
    if (typeof node.supersededBy === 'string' && node.supersededBy && (auto || personSuperseded.has(node.id))) hidden.add(node.id)
  }
  const partners = new Map()
  const join = (a, b) => { if (!partners.has(a)) partners.set(a, []); const list = partners.get(a); if (!list.includes(b)) list.push(b) }
  for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
    if (!record(edge) || edge.relation !== 'contradicts' || !byId.has(edge.source) || !byId.has(edge.target)) continue
    if (hidden.has(edge.source) || hidden.has(edge.target)) continue
    join(edge.source, edge.target); join(edge.target, edge.source)
  }
  const describe = id => {
    const node = byId.get(id), meta = info.get(id)
    const value = oneLine(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary, CONFLICT_READ_VALUE_CHARS)
    return `as of ${meta.at ?? 'an unknown time'}, source: ${meta.auto ? 'recorded automatically from a conversation' : 'confirmed by the person'}${meta.changeId ? ` (change ${meta.changeId})` : ''}: ${value}`
  }
  for (const [id, others] of partners) {
    const lines = [CONFLICT_READ_NOTE, `This fact, ${describe(id)}`, ...others.slice(0, CONFLICT_READ_MAX_PARTNERS).map(other => `Contradicted by, ${describe(other)}`)]
    notes.set(id, lines.join('\n'))
  }
  return { hidden, notes }
}
