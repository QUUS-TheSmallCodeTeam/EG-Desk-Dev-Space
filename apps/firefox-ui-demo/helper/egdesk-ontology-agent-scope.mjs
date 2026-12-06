// Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE, default off): the ontology has a common layer (every concept, snapshot and edge of the graph) and
// Agent-only records (role-only facts and memos that came out of one Agent's conversations). An Agent-only record is an ordinary concept node of the
// same ontology store (no new table, user_version unchanged) whose `scope` property is { agentProfileId, agentLabel }. A node without `scope` is common.
//
// Reading: a turn's candidates are the common layer plus that turn's own Agent's records, never another Agent's. A turn without an Agent sees the common
// layer only. The filter fails closed: a node whose scope is present but malformed belongs to nobody. Seeing something is not the right to change it:
// an Agent's turn never writes to the common layer unless the person picks 'promote' on the confirmation line.

export const AGENT_SCOPE_FLAG = 'EGDESK_ONTOLOGY_AGENT_SCOPE'
export const agentScopeOn = (env = process.env) => env?.[AGENT_SCOPE_FLAG] === 'on'

// New person-facing words of this feature (round l, L104; not approved yet). Collected here only.
export const AGENT_SCOPE_TEXT = Object.freeze({
  privateNote: '이 Agent에만 기록합니다.',           // appended to the confirmation sentence while the flag is on and the turn has an Agent
  promote: '공통으로 올리기',                        // confirmation line button: write to the common layer instead
  windowTitle: 'Agent 전용 기록',                    // ontology window: heading of the list of Agent-only records
  agentTag: label => `${label} 전용`,               // ontology window: which Agent a record belongs to
  unknownAgent: '이름 없는 Agent',                   // ontology window: the Agent's name is not recorded
  noteLabel: (title, label) => `${title} · ${label} 전용`,
  cancelBody: title => `"${title}" 계획은 이 Agent의 대화에서 취소되었다고 기록합니다.`,
})

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** true when the node carries a scope property at all (a common node has none). */
export const isScoped = node => isRecord(node) && node.scope !== undefined && node.scope !== null

/** The Agent profile id a scoped node belongs to; null for a common node and for a malformed scope. */
export function scopeAgentOf(node) {
  return isScoped(node) && isRecord(node.scope) && typeof node.scope.agentProfileId === 'string' && node.scope.agentProfileId ? node.scope.agentProfileId : null
}

/** May a turn of this Agent (null = no Agent) read the node? */
export const nodeVisibleTo = (node, agentProfileId) => !isScoped(node) || (typeof agentProfileId === 'string' && agentProfileId !== '' && scopeAgentOf(node) === agentProfileId)

/**
 * graphForAgent(graph, agentProfileId) → the graph this turn may read. A graph without Agent-only records is returned as it is (same object);
 * otherwise nodes of other Agents and the edges that touch them are left out. Nothing else is touched.
 */
export function graphForAgent(graph, agentProfileId = null) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const blocked = new Set((Array.isArray(graph?.prohibitions) ? graph.prohibitions : []).map(r => typeof r === 'string' ? r : r?.factId ?? r?.targetId).filter(Boolean))
  for (const r of graph?.membrainLog ?? []) if (r?.kind === 'forbid' && r.targetId) blocked.add(r.targetId)
  if (!blocked.size && !nodes.some(isScoped)) return graph
  const kept = nodes.filter(node => !blocked.has(node?.id) && nodeVisibleTo(node, agentProfileId))
  const ids = new Set(kept.map(node => node?.id))
  return { ...graph, nodes: kept, edges: (Array.isArray(graph.edges) ? graph.edges : []).filter(edge => ids.has(edge?.source) && ids.has(edge?.target)) }
}

/** The Agent-only records of a graph for the ontology window: [{ id, label, agentProfileId, agentLabel, about, body }] in store order. */
export function agentRecordsOf(graph) {
  return (Array.isArray(graph?.nodes) ? graph.nodes : []).filter(isScoped).map(node => ({
    id: String(node.id ?? ''), label: String(node.label ?? node.id ?? ''), agentProfileId: scopeAgentOf(node),
    agentLabel: isRecord(node.scope) && typeof node.scope.agentLabel === 'string' && node.scope.agentLabel ? node.scope.agentLabel : null,
    about: typeof node.about === 'string' ? node.about : null, body: typeof node.body === 'string' ? node.body : '',
  }))
}
