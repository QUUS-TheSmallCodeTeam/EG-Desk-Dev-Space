// Round l (L100): optional seed scope. EGDESK_ONTOLOGY_SEED_SCOPE=system imports only the system explanation layers
// (ontology / projection / ...) and leaves out the work subjects (company-server snapshots, the concepts only they use).
// Any other value (or none) means the whole seed, untouched. Only the first import of a profile ever reads this.
export const SEED_SCOPE_ENV = 'EGDESK_ONTOLOGY_SEED_SCOPE'
export const SNAPSHOT_TYPES = Object.freeze(['snapshot', 'composite_snapshot'])

export function seedScopeFromEnv(env = process.env) {
  return env?.[SEED_SCOPE_ENV] === 'system' ? 'system' : 'full'
}

// Work subjects are decided by kind and snapshot membership, never by a name list:
//  1. snapshot documents (type snapshot/composite_snapshot, or listed in graph.snapshots) and everything in graph.snapshots/occurrences/referenceEdges;
//  2. concepts that snapshot occurrences point to, kept only if some kept concept still links to them by an edge;
//  3. repeat: a concept whose every incoming edge comes from removed concepts goes too.
export function systemSeedRemovals(graph) {
  const nodes = graph.nodes || []
  const snapshotDocs = new Set([...(graph.snapshots || []).map(item => item.id), ...nodes.filter(n => SNAPSHOT_TYPES.includes(n.type)).map(n => n.id)])
  const targets = new Set((graph.occurrences || []).map(o => o.conceptId))
  const removed = new Set(snapshotDocs)
  const incoming = new Map()
  for (const edge of graph.edges || []) {
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    incoming.get(edge.target).push(edge.source)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const node of nodes) {
      if (removed.has(node.id)) continue
      const sources = (incoming.get(node.id) || []).filter(source => source !== node.id)
      const kept = sources.filter(source => !removed.has(source))
      if ((targets.has(node.id) && kept.length === 0) || (sources.length > 0 && kept.length === 0)) { removed.add(node.id); changed = true }
    }
  }
  return { removed, snapshotDocs }
}

const normDocPath = value => String(value ?? '').normalize('NFC').replace(/\\/g, '/')

export function filterSystemSeedGraph(graph) {
  const { removed } = systemSeedRemovals(graph || {})
  const keep = id => !removed.has(id)
  const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const rawEdges = Array.isArray(graph?.edges) ? graph.edges : []
  const nodes = rawNodes.filter(n => keep(n.id)).map(n => {
    const next = { ...n }
    if (n.relations && typeof n.relations === 'object') {
      next.relations = Object.fromEntries(Object.entries(n.relations).map(([k, v]) => [k, Array.isArray(v) ? v.filter(keep) : v]).filter(([, v]) => !Array.isArray(v) || v.length))
    }
    if (Array.isArray(n.relationEdges)) next.relationEdges = n.relationEdges.filter(e => keep(e.source) && keep(e.target) && (e.declaredBy == null || keep(e.declaredBy)))
    if (Array.isArray(n.viewCells)) next.viewCells = n.viewCells.filter(c => keep(c.node) && keep(c.view))
    return next
  })
  const edges = rawEdges.filter(e => keep(e.source) && keep(e.target) && (e.declaredBy == null || keep(e.declaredBy)))
  return { ...graph, nodeCount: nodes.length, edgeCount: edges.length, nodes, edges, snapshots: [], occurrences: [], referenceEdges: [] }
}

export function filterSystemSeedDocuments(documents, graph) {
  if (!Array.isArray(documents)) return documents
  const { removed } = systemSeedRemovals(graph || {})
  const rawNodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const paths = rawNodes.filter(n => removed.has(n.id) && n.path).map(n => normDocPath(n.path))
  return documents.filter(d => {
    const docPath = normDocPath(d?.path)
    return !paths.some(p => docPath === p || p.endsWith(`/${docPath}`))
  })
}

export function scopeSeed({ graph, rawGraphJson, sourceDocuments }, scope = 'full') {
  if (scope !== 'system') return { graph, rawGraphJson, sourceDocuments }
  const filtered = filterSystemSeedGraph(graph)
  return { graph: filtered, rawGraphJson: Buffer.from(`${JSON.stringify(filtered, null, 2)}\n`), sourceDocuments: filterSystemSeedDocuments(sourceDocuments, graph) }
}
