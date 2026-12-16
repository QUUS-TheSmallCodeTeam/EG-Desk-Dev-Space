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
const low = value => (typeof value === 'string' ? value.trim().toLowerCase() : '')
const PROHIBITED_STATUSES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'tombstoned'])
const PROHIBITED_POLICIES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'never'])
const PROHIBITED_TYPES = new Set(['prohibited', 'prohibition', 'do_not_remember', 'forbid', 'tombstone'])
const PROHIBITED_LOG_KINDS = new Set(['forbid', 'memory_forbid', 'prohibit', 'do_not_remember'])

/** true when a node, snapshot, occurrence, edge or tombstone carries a prohibition marker. */
export function isProhibitedRecord(item) {
  if (!isRecord(item)) return false
  if (item.prohibited === true || item.forbidden === true || item.forbid === true || item.doNotRemember === true) return true
  if (PROHIBITED_STATUSES.has(low(item.status)) || PROHIBITED_STATUSES.has(low(item.snapshotStatus))) return true
  if (PROHIBITED_POLICIES.has(low(item.memoryPolicy))) return true
  if (PROHIBITED_TYPES.has(low(item.type)) || PROHIBITED_TYPES.has(low(item.kind))) return true
  return false
}

/** true when the node carries a scope property at all (a common node has none). */
export const isScoped = node => isRecord(node) && node.scope !== undefined && node.scope !== null

/** The Agent profile id a scoped node belongs to; null for a common node and for a malformed scope. */
export function scopeAgentOf(node) {
  return isScoped(node) && isRecord(node.scope) && typeof node.scope.agentProfileId === 'string' && node.scope.agentProfileId ? node.scope.agentProfileId : null
}

/** May a turn of this Agent (null = no Agent) read the node? */
export const nodeVisibleTo = (node, agentProfileId) => !isScoped(node) || (typeof agentProfileId === 'string' && agentProfileId !== '' && scopeAgentOf(node) === agentProfileId)

function collectBlockedIds(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const snapshots = Array.isArray(graph?.snapshots) ? graph.snapshots : []
  const occurrences = Array.isArray(graph?.occurrences) ? graph.occurrences : []
  const edges = Array.isArray(graph?.edges) ? graph.edges : []
  const referenceEdges = Array.isArray(graph?.referenceEdges) ? graph.referenceEdges : []
  const blocked = new Set()
  const addId = value => { if (typeof value === 'string' && value.trim()) blocked.add(value.trim()) }
  const hasBlocked = (...values) => values.some(v => typeof v === 'string' && v.trim() && blocked.has(v.trim()))

  for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const r of list) {
      if (typeof r === 'string') addId(r)
      else if (isRecord(r)) {
        addId(r.factId); addId(r.nodeId); addId(r.targetId); addId(r.snapshotId); addId(r.refId); addId(r.conceptId); addId(r.subjectId); addId(r.id)
      }
    }
  }
  for (const r of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
    if (!isRecord(r)) continue
    const isForbidRow = PROHIBITED_LOG_KINDS.has(low(r.kind)) || r.prohibited === true || r.forbidden === true || r.forbid === true ||
      r.provenance?.prohibited === true || r.provenance?.forbidden === true
    if (!isForbidRow) continue
    addId(r.targetId); addId(r.factId); addId(r.nodeId); addId(r.snapshotId)
    for (const item of [...(Array.isArray(r.added) ? r.added : []), ...(Array.isArray(r.changes) ? r.changes : [])]) {
      if (!isRecord(item)) continue
      addId(item.key); addId(item.record?.id); addId(item.record?.snapshotId); addId(item.record?.refId)
    }
  }
  let hasDirectProhibited = false
  for (const node of nodes) {
    if (!isProhibitedRecord(node)) continue
    hasDirectProhibited = true
    addId(node.id)
    if (node.type === 'snapshot' || node.type === 'composite_snapshot') addId(node.snapshotId)
  }
  for (const snap of snapshots) {
    if (!isProhibitedRecord(snap)) continue
    hasDirectProhibited = true
    addId(snap.snapshotId); addId(snap.id); addId(snap.rootRef)
  }
  const allOccurrences = [
    ...occurrences,
    ...snapshots.flatMap(snap => (isRecord(snap) && Array.isArray(snap.occurrences) ? snap.occurrences : [])),
    ...nodes.flatMap(node => (isRecord(node) && Array.isArray(node.occurrences) ? node.occurrences : [])),
  ]
  for (const occ of allOccurrences) {
    if (!isProhibitedRecord(occ)) continue
    hasDirectProhibited = true
    addId(occ.refId); addId(occ.id)
  }
  for (const edge of edges) {
    if (!isProhibitedRecord(edge)) continue
    hasDirectProhibited = true
    addId(edge.id)
  }
  for (const edge of referenceEdges) {
    if (!isProhibitedRecord(edge)) continue
    hasDirectProhibited = true
    addId(edge.id)
  }

  // Cascade prohibitions across linked nodes, snapshots, and nested occurrences until fixpoint.
  const maxPasses = nodes.length + snapshots.length + allOccurrences.length + 1
  for (let pass = 0; pass < maxPasses && blocked.size > 0; pass++) {
    const before = blocked.size
    for (const node of nodes) {
      if (!isRecord(node)) continue
      if (hasBlocked(node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId)) {
        addId(node.id)
        if (node.type === 'snapshot' || node.type === 'composite_snapshot') addId(node.snapshotId)
      }
    }
    for (const snap of snapshots) {
      if (!isRecord(snap)) continue
      if (hasBlocked(snap.snapshotId, snap.id, snap.subjectId, snap.rootRef, snap.rootConceptId, snap.conceptId)) {
        addId(snap.snapshotId); addId(snap.id); addId(snap.rootRef)
      }
    }
    for (const occ of allOccurrences) {
      if (!isRecord(occ)) continue
      if (hasBlocked(occ.refId, occ.id, occ.conceptId, occ.subjectId, occ.snapshotId, occ.parentRef, occ.snapshotDocId)) {
        addId(occ.refId); addId(occ.id)
      }
    }
    if (blocked.size === before) break
  }

  return { nodes, snapshots, occurrences, edges, referenceEdges, blocked, hasDirectProhibited, hasBlocked }
}

function sanitizeRelations(relations, isHiddenId) {
  if (!isRecord(relations)) return { changed: false, value: relations }
  let changed = false
  const out = {}
  for (const [key, val] of Object.entries(relations)) {
    if (typeof val === 'string') {
      if (isHiddenId(val)) { changed = true; continue }
      out[key] = val
    } else if (Array.isArray(val)) {
      const next = val.filter(v => typeof v !== 'string' || !isHiddenId(v))
      if (next.length !== val.length) changed = true
      if (next.length > 0) out[key] = next
      else changed = true
    } else {
      out[key] = val
    }
  }
  return { changed, value: changed ? out : relations }
}

function sanitizeRelationEdges(relationEdges, isHiddenId) {
  if (!Array.isArray(relationEdges)) return { changed: false, value: relationEdges }
  const next = relationEdges.filter(edge => {
    if (!isRecord(edge)) return false
    if (isProhibitedRecord(edge)) return false
    if (typeof edge.target === 'string' && isHiddenId(edge.target)) return false
    if (typeof edge.source === 'string' && isHiddenId(edge.source)) return false
    if (typeof edge.targetId === 'string' && isHiddenId(edge.targetId)) return false
    if (typeof edge.sourceId === 'string' && isHiddenId(edge.sourceId)) return false
    return true
  })
  return { changed: next.length !== relationEdges.length, value: next.length !== relationEdges.length ? next : relationEdges }
}

function isRedactedForbidAuditRow(row) {
  if (!isRecord(row) || low(row.kind) !== 'forbid') return false
  if (Array.isArray(row.added) && row.added.some(item => isRecord(item?.record))) return false
  if (Array.isArray(row.changes) && row.changes.length > 0) return false
  if (typeof row.provenance?.messageSnippet === 'string' && row.provenance.messageSnippet.trim()) return false
  return true
}

function logRowTouchesIds(row, idMatch) {
  if (!isRecord(row)) return false
  if (idMatch(row.aboutConceptId, row.targetId, row.factId, row.nodeId, row.subjectId, row.snapshotId)) return true
  for (const item of [...(Array.isArray(row.added) ? row.added : []), ...(Array.isArray(row.changes) ? row.changes : [])]) {
    if (!isRecord(item)) continue
    if (idMatch(item.key, item.record?.id, item.record?.about, item.record?.subjectId, item.record?.snapshotId, item.record?.refId)) return true
  }
  return false
}

function logRowBlockedByProhibition(row, hasBlocked) {
  if (!isRecord(row)) return false
  if (isRedactedForbidAuditRow(row) || row.redacted === true) return false
  if (isProhibitedRecord(row)) return true
  if (Array.isArray(row.added) && row.added.some(item => isRecord(item?.record) && isProhibitedRecord(item.record))) return true
  return logRowTouchesIds(row, hasBlocked)
}

function logRowHiddenForAgent(row, agentProfileId, hiddenScopedIds) {
  if (!isRecord(row)) return false
  const provAgent = typeof row.provenance?.agentProfileId === 'string' && row.provenance.agentProfileId ? row.provenance.agentProfileId : null
  if (provAgent && provAgent !== agentProfileId) return true
  if (row.provenance?.scope === 'agent' && !provAgent) return true
  if (isScoped(row) && !nodeVisibleTo(row, agentProfileId)) return true
  for (const item of [...(Array.isArray(row.added) ? row.added : []), ...(Array.isArray(row.changes) ? row.changes : [])]) {
    if (!isRecord(item)) continue
    if (isRecord(item.record) && !nodeVisibleTo(item.record, agentProfileId)) return true
  }
  return logRowTouchesIds(row, (...vals) => vals.some(v => typeof v === 'string' && hiddenScopedIds.has(v)))
}

/**
 * stripProhibitedFromGraph(graph) → removes prohibited/tombstoned items (and their cascading edges, snapshots, occurrences,
 * relation pointers, and unredacted membrainLog entries) while preserving non-prohibited Agent-scoped records (for the Ontology window).
 * Returns the exact same graph object when nothing needs stripping.
 */
export function stripProhibitedFromGraph(graph) {
  if (!isRecord(graph)) return graph
  const { nodes, snapshots, occurrences, edges, referenceEdges, blocked, hasDirectProhibited, hasBlocked } = collectBlockedIds(graph)
  const rawLog = Array.isArray(graph.membrainLog) ? graph.membrainLog : null
  if (!blocked.size && !hasDirectProhibited) return graph

  const isHiddenId = id => typeof id === 'string' && id.trim() !== '' && blocked.has(id.trim())
  const keepOcc = occ => isRecord(occ) && !isProhibitedRecord(occ) && !hasBlocked(occ.refId, occ.id, occ.conceptId, occ.subjectId, occ.snapshotId, occ.parentRef, occ.snapshotDocId)
  const keepRefEdge = edge => isRecord(edge) && !isProhibitedRecord(edge) && !hasBlocked(edge.id, edge.sourceRef, edge.targetRef, edge.declaredBy, edge.source, edge.target, edge.fromRef, edge.toRef)
  let mutated = false
  const sanitizeItem = item => {
    const nextOccs = Array.isArray(item.occurrences) ? item.occurrences.filter(keepOcc) : null
    const nextRefs = Array.isArray(item.referenceEdges) ? item.referenceEdges.filter(keepRefEdge) : null
    const rel = sanitizeRelations(item.relations, isHiddenId)
    const relEdges = sanitizeRelationEdges(item.relationEdges, isHiddenId)
    const occChanged = nextOccs !== null && nextOccs.length !== item.occurrences.length
    const refChanged = nextRefs !== null && nextRefs.length !== item.referenceEdges.length
    if (!occChanged && !refChanged && !rel.changed && !relEdges.changed) return item
    mutated = true
    return {
      ...item,
      ...(occChanged ? { occurrences: nextOccs } : {}),
      ...(refChanged ? { referenceEdges: nextRefs } : {}),
      ...(rel.changed ? { relations: rel.value } : {}),
      ...(relEdges.changed ? { relationEdges: relEdges.value } : {}),
    }
  }

  const keptRawNodes = nodes.filter(node => isRecord(node) && !isProhibitedRecord(node) && !hasBlocked(node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId))
  if (keptRawNodes.length !== nodes.length) mutated = true
  const ids = new Set(keptRawNodes.map(node => node.id))
  const keptNodes = keptRawNodes.map(sanitizeItem)
  const keptEdges = edges.filter(edge => isRecord(edge) && !isProhibitedRecord(edge) && !hasBlocked(edge.id, edge.source, edge.target, edge.declaredBy) && ids.has(edge.source) && ids.has(edge.target))
  if (keptEdges.length !== edges.length) mutated = true
  const keptSnapshots = snapshots.filter(snap => isRecord(snap) && !isProhibitedRecord(snap) && !hasBlocked(snap.snapshotId, snap.id, snap.subjectId, snap.rootRef, snap.rootConceptId, snap.conceptId)).map(sanitizeItem)
  if (keptSnapshots.length !== snapshots.length) mutated = true
  const keptOccurrences = occurrences.filter(keepOcc)
  if (keptOccurrences.length !== occurrences.length) mutated = true
  const keptRefEdges = Array.isArray(graph.referenceEdges) ? referenceEdges.filter(keepRefEdge) : undefined
  if (keptRefEdges && keptRefEdges.length !== referenceEdges.length) mutated = true
  const keptLog = rawLog ? rawLog.filter(row => !logRowBlockedByProhibition(row, hasBlocked)) : undefined
  if (keptLog && keptLog.length !== rawLog.length) mutated = true
  if (!mutated) return graph

  return {
    ...graph,
    nodes: keptNodes,
    edges: keptEdges,
    ...(typeof graph.nodeCount === 'number' ? { nodeCount: keptNodes.length } : {}),
    ...(typeof graph.edgeCount === 'number' ? { edgeCount: keptEdges.length } : {}),
    ...(Array.isArray(graph.snapshots) ? { snapshots: keptSnapshots } : {}),
    ...(Array.isArray(graph.occurrences) ? { occurrences: keptOccurrences } : {}),
    ...(keptRefEdges ? { referenceEdges: keptRefEdges } : {}),
    ...(keptLog ? { membrainLog: keptLog } : {}),
  }
}

/**
 * graphForAgent(graph, agentProfileId) → the graph this turn may read. A graph without Agent-only or prohibited records is returned as it is (same object);
 * otherwise prohibited/tombstoned items, nodes of other Agents, and any snapshots, occurrences, or edges that touch them are left out.
 */
export function graphForAgent(graph, agentProfileId = null) {
  const { nodes, snapshots, occurrences, edges, referenceEdges, blocked, hasDirectProhibited, hasBlocked } = collectBlockedIds(graph)
  const rawLog = Array.isArray(graph?.membrainLog) ? graph.membrainLog : null
  const hasScopedLog = Boolean(rawLog && rawLog.some(row => isRecord(row) && (isScoped(row) || row.provenance?.scope === 'agent' || (typeof row.provenance?.agentProfileId === 'string' && row.provenance.agentProfileId))))
  const hasScoped = hasScopedLog || nodes.some(isScoped) || edges.some(isScoped) || snapshots.some(isScoped) || occurrences.some(isScoped) || referenceEdges.some(isScoped)
  if (!blocked.size && !hasDirectProhibited && !hasScoped) return graph

  const keptRawNodes = nodes.filter(node => isRecord(node) && !isProhibitedRecord(node) && !hasBlocked(node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId) && nodeVisibleTo(node, agentProfileId))
  const ids = new Set(keptRawNodes.map(node => node.id))
  const hiddenScopedIds = new Set(nodes.filter(node => isRecord(node) && typeof node.id === 'string' && !ids.has(node.id) && isScoped(node)).map(node => node.id))
  const hiddenScopedSnapshotIds = new Set()
  const hiddenScopedOccIds = new Set()
  for (const node of nodes) {
    if (!isRecord(node) || !hiddenScopedIds.has(node.id)) continue
    if (typeof node.snapshotId === 'string' && node.snapshotId) hiddenScopedSnapshotIds.add(node.snapshotId)
  }
  for (const snap of snapshots) {
    if (!isRecord(snap)) continue
    if (!nodeVisibleTo(snap, agentProfileId) || hiddenScopedIds.has(snap.id) || hiddenScopedIds.has(snap.subjectId) || hiddenScopedIds.has(snap.rootConceptId) || hiddenScopedIds.has(snap.conceptId) || hiddenScopedSnapshotIds.has(snap.snapshotId)) {
      if (typeof snap.snapshotId === 'string' && snap.snapshotId) hiddenScopedSnapshotIds.add(snap.snapshotId)
      if (typeof snap.id === 'string' && snap.id) hiddenScopedIds.add(snap.id)
      if (typeof snap.rootRef === 'string' && snap.rootRef) hiddenScopedOccIds.add(snap.rootRef)
    }
  }
  const allOccsForHidden = [
    ...occurrences,
    ...snapshots.flatMap(snap => (isRecord(snap) && Array.isArray(snap.occurrences) ? snap.occurrences : [])),
  ]
  const maxOccPasses = allOccsForHidden.length + 1
  for (let pass = 0; pass < maxOccPasses; pass++) {
    const before = hiddenScopedOccIds.size
    for (const occ of allOccsForHidden) {
      if (!isRecord(occ)) continue
      const hidden = !nodeVisibleTo(occ, agentProfileId) ||
        hiddenScopedIds.has(occ.conceptId) || hiddenScopedIds.has(occ.subjectId) || hiddenScopedIds.has(occ.snapshotDocId) ||
        hiddenScopedSnapshotIds.has(occ.snapshotId) || hiddenScopedSnapshotIds.has(occ.snapshotDocId) ||
        hiddenScopedOccIds.has(occ.refId) || hiddenScopedOccIds.has(occ.id) || hiddenScopedOccIds.has(occ.parentRef)
      if (!hidden) continue
      if (typeof occ.refId === 'string' && occ.refId) hiddenScopedOccIds.add(occ.refId)
      if (typeof occ.id === 'string' && occ.id) hiddenScopedOccIds.add(occ.id)
    }
    if (hiddenScopedOccIds.size === before) break
  }

  const keepOcc = occ => isRecord(occ) && !isProhibitedRecord(occ) &&
    !hasBlocked(occ.refId, occ.id, occ.conceptId, occ.subjectId, occ.snapshotId, occ.parentRef, occ.snapshotDocId) &&
    !hiddenScopedOccIds.has(occ.refId) && !hiddenScopedOccIds.has(occ.id) &&
    !hiddenScopedIds.has(occ.conceptId) && !hiddenScopedIds.has(occ.subjectId) && !hiddenScopedIds.has(occ.snapshotDocId) &&
    !hiddenScopedSnapshotIds.has(occ.snapshotId) && nodeVisibleTo(occ, agentProfileId)
  const keepRefEdge = edge => isRecord(edge) && !isProhibitedRecord(edge) &&
    !hasBlocked(edge.id, edge.sourceRef, edge.targetRef, edge.declaredBy, edge.source, edge.target, edge.fromRef, edge.toRef) &&
    !hiddenScopedIds.has(edge.declaredBy) && !hiddenScopedIds.has(edge.source) && !hiddenScopedIds.has(edge.target) &&
    !hiddenScopedOccIds.has(edge.sourceRef) && !hiddenScopedOccIds.has(edge.targetRef) &&
    !hiddenScopedOccIds.has(edge.fromRef) && !hiddenScopedOccIds.has(edge.toRef) &&
    nodeVisibleTo(edge, agentProfileId)
  const isHiddenId = id => typeof id === 'string' && id.trim() !== '' && (blocked.has(id.trim()) || hiddenScopedIds.has(id.trim()) || hiddenScopedSnapshotIds.has(id.trim()) || hiddenScopedOccIds.has(id.trim()))
  const sanitizeNestedContainer = item => {
    const nextOccs = Array.isArray(item.occurrences) ? item.occurrences.filter(keepOcc) : null
    const nextRefs = Array.isArray(item.referenceEdges) ? item.referenceEdges.filter(keepRefEdge) : null
    const rel = sanitizeRelations(item.relations, isHiddenId)
    const relEdges = sanitizeRelationEdges(item.relationEdges, isHiddenId)
    const occChanged = nextOccs !== null && nextOccs.length !== item.occurrences.length
    const refChanged = nextRefs !== null && nextRefs.length !== item.referenceEdges.length
    if (!occChanged && !refChanged && !rel.changed && !relEdges.changed) return item
    return {
      ...item,
      ...(occChanged ? { occurrences: nextOccs } : {}),
      ...(refChanged ? { referenceEdges: nextRefs } : {}),
      ...(rel.changed ? { relations: rel.value } : {}),
      ...(relEdges.changed ? { relationEdges: relEdges.value } : {}),
    }
  }

  const kept = keptRawNodes.map(sanitizeNestedContainer)
  const keptEdges = edges.filter(edge => isRecord(edge) && !isProhibitedRecord(edge) && !hasBlocked(edge.id, edge.source, edge.target, edge.declaredBy) && !hiddenScopedIds.has(edge.declaredBy) && ids.has(edge.source) && ids.has(edge.target) && nodeVisibleTo(edge, agentProfileId))
  const keptSnapshots = snapshots.filter(snap => isRecord(snap) && !isProhibitedRecord(snap) && !hasBlocked(snap.snapshotId, snap.id, snap.subjectId, snap.rootRef, snap.rootConceptId, snap.conceptId) && !hiddenScopedIds.has(snap.id) && !hiddenScopedIds.has(snap.subjectId) && !hiddenScopedIds.has(snap.rootConceptId) && !hiddenScopedIds.has(snap.conceptId) && !hiddenScopedSnapshotIds.has(snap.snapshotId) && nodeVisibleTo(snap, agentProfileId)).map(sanitizeNestedContainer)
  const keptOccurrences = occurrences.filter(keepOcc)
  const keptRefEdges = Array.isArray(graph?.referenceEdges)
    ? referenceEdges.filter(keepRefEdge)
    : undefined
  const keptLog = rawLog
    ? rawLog.filter(row => !logRowBlockedByProhibition(row, hasBlocked) && !logRowHiddenForAgent(row, agentProfileId, hiddenScopedIds))
    : undefined

  return {
    ...graph,
    nodes: kept,
    edges: keptEdges,
    ...(Array.isArray(graph?.snapshots) ? { snapshots: keptSnapshots } : {}),
    ...(Array.isArray(graph?.occurrences) ? { occurrences: keptOccurrences } : {}),
    ...(keptRefEdges ? { referenceEdges: keptRefEdges } : {}),
    ...(keptLog ? { membrainLog: keptLog } : {}),
  }
}

/** The Agent-only records of a graph for the ontology window: [{ id, label, agentProfileId, agentLabel, about, body }] in store order. */
export function agentRecordsOf(graph) {
  const { nodes, hasBlocked } = collectBlockedIds(graph)
  return nodes.filter(node => isScoped(node) && !isProhibitedRecord(node) && !hasBlocked(node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId)).map(node => ({
    id: String(node.id ?? ''), label: String(node.label ?? node.id ?? ''), agentProfileId: scopeAgentOf(node),
    agentLabel: isRecord(node.scope) && typeof node.scope.agentLabel === 'string' && node.scope.agentLabel ? node.scope.agentLabel : null,
    about: typeof node.about === 'string' ? node.about : null, body: typeof node.body === 'string' ? node.body : '',
  }))
}
