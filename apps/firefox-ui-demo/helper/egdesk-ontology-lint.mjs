// Ontology lint (round o, lane ONTOLINT; flag EGDESK_ONTOLOGY_LINT, default on since 82ea9ac27, read by the bridge, capability ontologyLint).
// A pure, read-only structure check over the graph a store returns (readGraph). Facts only: no word lists, no judgment of meaning, no model call,
// no write, no repair. Every finding has a stable id (the same graph gives the same ids, in the same order) and closed fields.
import { createHash } from 'node:crypto'

export const ONTOLOGY_LINT_FLAG = 'EGDESK_ONTOLOGY_LINT'
export const ontologyLintEnabled = value => value === 'on'
export const LINT_KINDS = Object.freeze(['missing_ref', 'orphan', 'shared_name', 'self_relation', 'duplicate_relation', 'parent_cycle'])

const list = value => (Array.isArray(value) ? value : [])
const text = value => (typeof value === 'string' && value ? value : null)
const keyOf = value => (typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '')
const findingId = (kind, ...parts) => `${kind}:${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12)}`
const PROHIBITED_STATES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'tombstoned', 'tombstone', 'prohibition'])
const isProhibited = item => Boolean(item && typeof item === 'object' && (
  item.prohibited === true || item.forbidden === true || item.forbid === true || item.doNotRemember === true
  || PROHIBITED_STATES.has(keyOf(item.status)) || PROHIBITED_STATES.has(keyOf(item.memoryPolicy))
  || PROHIBITED_STATES.has(keyOf(item.type)) || PROHIBITED_STATES.has(keyOf(item.kind))
))
const collectLintBlockedIds = (graph, rawNodes) => {
  const blocked = new Set(rawNodes.filter(isProhibited).map(node => node.id))
  for (const node of rawNodes) {
    if (isProhibited(node) && text(node.snapshotId)) blocked.add(node.snapshotId)
  }
  for (const rules of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    for (const rule of list(rules)) {
      const id = typeof rule === 'string' ? rule : text(rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.snapshotId ?? rule?.refId ?? rule?.id)
      if (id) blocked.add(id)
    }
  }
  const rawSnaps = list(graph?.snapshots)
  const rawOccs = list(graph?.occurrences)
  for (const snap of rawSnaps) {
    if (!snap || typeof snap !== 'object') continue
    if (isProhibited(snap) || blocked.has(snap.id) || blocked.has(snap.snapshotId) || blocked.has(snap.subjectId)) {
      for (const k of [snap.id, snap.snapshotId, snap.rootRef]) if (text(k)) blocked.add(k)
    }
  }
  const maxPasses = rawOccs.length + 1
  for (let pass = 0; pass < maxPasses && blocked.size > 0; pass++) {
    const before = blocked.size
    for (const occ of rawOccs) {
      if (!occ || typeof occ !== 'object') continue
      if (isProhibited(occ) || blocked.has(occ.refId) || blocked.has(occ.id) || blocked.has(occ.conceptId) || blocked.has(occ.subjectId) || blocked.has(occ.snapshotId) || blocked.has(occ.parentRef)) {
        for (const k of [occ.refId, occ.id]) if (text(k)) blocked.add(k)
      }
    }
    if (blocked.size === before) break
  }
  return blocked
}

/** Pure normalized subject key: NFKC + lowercase + strips whitespace, underscores, slashes, middle dots, bullets, and Unicode dashes. */
export function normalizeSubjectKey(value) {
  if (typeof value !== 'string') return ''
  return value.normalize('NFKC').toLowerCase().replace(/[\s_·•/\p{Pd}]+/gu, '')
}

/** graph (the store's readGraph() result) → { findings: [{ id, kind, subject, refs, detail }], counts } (never throws on a malformed graph; unreadable parts are skipped) */
export function lintOntologyGraph(graph) {
  const isObject = item => item !== null && typeof item === 'object'
  const rawNodes = list(graph?.nodes).filter(node => text(node?.id))
  const blockedNodeIds = collectLintBlockedIds(graph, rawNodes)
  const nodes = rawNodes.filter(node => !blockedNodeIds.has(node.id) && !blockedNodeIds.has(node.about) && !blockedNodeIds.has(node.subjectId))
  const edges = list(graph?.edges).filter(item => isObject(item) && !isProhibited(item) && !blockedNodeIds.has(item.source) && !blockedNodeIds.has(item.target) && !blockedNodeIds.has(item.declaredBy))
  const snapshots = list(graph?.snapshots).filter(item => isObject(item) && !isProhibited(item) && !blockedNodeIds.has(item.id) && !blockedNodeIds.has(item.snapshotId) && !blockedNodeIds.has(item.subjectId))
  const occurrences = list(graph?.occurrences).filter(item => isObject(item) && !isProhibited(item) && !blockedNodeIds.has(item.refId) && !blockedNodeIds.has(item.id) && !blockedNodeIds.has(item.conceptId) && !blockedNodeIds.has(item.subjectId) && !blockedNodeIds.has(item.snapshotId) && !blockedNodeIds.has(item.parentRef))
  const referenceEdges = list(graph?.referenceEdges).filter(item => isObject(item) && !isProhibited(item) && !blockedNodeIds.has(item.declaredBy) && !blockedNodeIds.has(item.sourceRef) && !blockedNodeIds.has(item.targetRef))
  const concepts = new Set(nodes.map(node => node.id)), snapshotIds = new Set(snapshots.map(item => item?.snapshotId).filter(text))
  const refIds = new Set(occurrences.map(item => item?.refId).filter(text))
  const found = new Map()
  const add = (kind, subject, refs, detail, ...idParts) => { const id = findingId(kind, subject, ...idParts); if (!found.has(id)) found.set(id, { id, kind, subject, refs, detail }) }
  const missing = (subject, field, target, owner) => add('missing_ref', subject, [target], field, owner, field, target)

  // 1. references to concepts, snapshots or occurrences that do not exist
  const reached = new Set()
  const touch = (...ids) => { for (const id of ids) if (text(id)) reached.add(id) }
  for (const edge of edges) {
    touch(edge?.source, edge?.target, edge?.declaredBy)
    for (const field of ['source', 'target', 'declaredBy']) if (edge?.[field] != null && !concepts.has(edge[field])) missing(text(edge?.id) ?? '', `edges.${field}`, String(edge[field]), `edge:${edge?.id}`)
    if (text(edge?.source) && edge.source === edge.target) add('self_relation', edge.source, [edge.source], `edges:${edge.relation ?? ''}`, 'edge', edge.id)
  }
  const seenEdge = new Set()
  for (const edge of edges) {
    const signature = JSON.stringify([edge?.source, edge?.relation, edge?.target])
    if (seenEdge.has(signature)) add('duplicate_relation', String(edge?.source ?? ''), [String(edge?.target ?? '')], `edges:${edge?.relation ?? ''}`, signature)
    seenEdge.add(signature)
  }
  for (const node of nodes) {
    const own = Object.entries(node.relations && typeof node.relations === 'object' ? node.relations : {})
    for (const [relation, targets] of own) {
      const seen = new Set()
      for (const target of list(targets)) {
        if (blockedNodeIds.has(target)) continue
        touch(node.id, target)
        if (!concepts.has(target)) missing(node.id, `relations.${relation}`, String(target), `node:${node.id}`)
        else if (target === node.id) add('self_relation', node.id, [node.id], `relations.${relation}`, 'relations', node.id, relation)
        if (seen.has(target)) add('duplicate_relation', node.id, [String(target)], `relations.${relation}`, 'relations', node.id, relation, String(target))
        seen.add(target)
      }
    }
    const mapSeen = new Set()
    for (const edge of list(node.relationEdges).filter(isObject)) {
      if (isProhibited(edge) || blockedNodeIds.has(edge?.source) || blockedNodeIds.has(edge?.target)) continue
      touch(node.id, edge?.source, edge?.target)
      for (const field of ['source', 'target']) if (edge?.[field] != null && !concepts.has(edge[field])) missing(node.id, `relationEdges.${field}`, String(edge[field]), `node:${node.id}`)
      if (text(edge?.source) && edge.source === edge.target) add('self_relation', edge.source, [edge.source], `relationEdges:${edge.relation ?? ''}`, 'map', node.id, edge.relation)
      const signature = JSON.stringify([edge?.source, edge?.relation, edge?.target])
      if (mapSeen.has(signature)) add('duplicate_relation', node.id, [String(edge?.target ?? '')], `relationEdges:${edge?.relation ?? ''}`, 'map', signature)
      mapSeen.add(signature)
    }
  }
  for (const snapshot of snapshots) {
    touch(snapshot?.id)
    if (snapshot?.id != null && !concepts.has(snapshot.id)) missing(String(snapshot.snapshotId ?? ''), 'snapshots.id', String(snapshot.id), `snapshot:${snapshot.snapshotId}`)
    if (snapshot?.continuesFrom != null && !snapshotIds.has(snapshot.continuesFrom)) missing(String(snapshot.snapshotId ?? ''), 'snapshots.continuesFrom', String(snapshot.continuesFrom), `snapshot:${snapshot.snapshotId}`)
    if (snapshot?.rootRef != null && !refIds.has(snapshot.rootRef)) missing(String(snapshot.snapshotId ?? ''), 'snapshots.rootRef', String(snapshot.rootRef), `snapshot:${snapshot.snapshotId}`)
  }
  for (const occurrence of occurrences) {
    touch(occurrence?.conceptId)
    if (occurrence?.conceptId != null && !concepts.has(occurrence.conceptId)) missing(String(occurrence.refId ?? ''), 'occurrences.conceptId', String(occurrence.conceptId), `occurrence:${occurrence.refId}`)
    if (occurrence?.snapshotId != null && !snapshotIds.has(occurrence.snapshotId)) missing(String(occurrence.refId ?? ''), 'occurrences.snapshotId', String(occurrence.snapshotId), `occurrence:${occurrence.refId}`)
    if (occurrence?.parentRef != null && !refIds.has(occurrence.parentRef)) missing(String(occurrence.refId ?? ''), 'occurrences.parentRef', String(occurrence.parentRef), `occurrence:${occurrence.refId}`)
  }
  const byRef = new Map(occurrences.filter(item => text(item?.refId)).map(item => [item.refId, item]))
  const done = new Set()
  const cycleSeen = new Set()
  for (const occurrence of byRef.values()) {
    if (done.has(occurrence.refId)) continue
    const path = new Set()
    let current = occurrence
    while (current && !done.has(current.refId) && !path.has(current.refId)) { path.add(current.refId); current = byRef.get(current.parentRef) }
    if (current && path.has(current.refId) && !cycleSeen.has(current.refId)) {
      const loop = []; let step = current
      do { loop.push(step.refId); step = byRef.get(step.parentRef) } while (step && step !== current)
      for (const ref of loop) cycleSeen.add(ref)
      const first = [...loop].sort()[0]
      add('parent_cycle', first, loop.sort(), 'occurrences.parentRef', first)
    }
    for (const ref of path) done.add(ref)
  }
  for (const edge of referenceEdges) {
    for (const field of ['sourceRef', 'targetRef']) if (edge?.[field] != null && !refIds.has(edge[field])) missing(String(edge?.id ?? ''), `referenceEdges.${field}`, String(edge[field]), `referenceEdge:${edge?.id}`)
    if (edge?.declaredBy != null && !concepts.has(edge.declaredBy)) missing(String(edge?.id ?? ''), 'referenceEdges.declaredBy', String(edge.declaredBy), `referenceEdge:${edge?.id}`)
    if (text(edge?.sourceRef) && edge.sourceRef === edge.targetRef) add('self_relation', String(edge.declaredBy ?? ''), [edge.sourceRef], `referenceEdges:${edge.relation ?? ''}`, 'reference', edge.id)
    touch(edge?.declaredBy)
  }

  // 2. a concept no relation, map or snapshot reaches
  for (const node of nodes) if (!reached.has(node.id)) add('orphan', node.id, [], 'unreached', node.id)

  // 3. one alias or label claimed by more than one concept (same text after NFKC, trim, lower case)
  const claims = new Map()
  for (const node of nodes) {
    for (const name of new Set([text(node.label), ...list(node.aliases).map(text)].filter(Boolean).map(keyOf).filter(Boolean))) {
      if (!claims.has(name)) claims.set(name, new Set())
      claims.get(name).add(node.id)
    }
  }
  // Round p batch 4 (ONTOREC): a fact that a newer value replaced (supersededBy) is history, not a duplicate; a fact that shares its name with the concept it is about is that concept's note, not a second concept.
  const byId = new Map(nodes.map(node => [node.id, node]))
  const isFact = node => node?.type === 'fact'
  for (const [name, owners] of claims) {
    const kept = [...owners].filter(id => { const node = byId.get(id); return !(isFact(node) && ((typeof node.supersededBy === 'string' && node.supersededBy) || (typeof node.about === 'string' && owners.has(node.about) && node.about !== id && !isFact(byId.get(node.about))))) })
    if (kept.length > 1) { const ids = kept.sort(); add('shared_name', ids[0], ids, name, name) }
  }

  const findings = [...found.values()].sort((a, b) => (a.kind === b.kind ? (a.subject === b.subject ? (a.id < b.id ? -1 : 1) : a.subject < b.subject ? -1 : 1) : LINT_KINDS.indexOf(a.kind) - LINT_KINDS.indexOf(b.kind)))
  const counts = Object.fromEntries(LINT_KINDS.map(kind => [kind, findings.filter(item => item.kind === kind).length]))
  return { findings, counts }
}

/**
 * Pure read-only near-duplicate subject detection over a graph.
 * Flags distinct subject-like concept nodes whose normalized keys collide (e.g. spacing, dash, underscore, or width differences).
 * Skips facts, agent notes, places, snapshot docs, agent-scoped records, and prohibited nodes.
 */
export function findNearDuplicateSubjects(graph) {
  const rawNodes = list(graph?.nodes).filter(node => node && typeof node === 'object' && text(node.id))
  const blocked = collectLintBlockedIds(graph, rawNodes)
  const isSubjectNode = node => !blocked.has(node.id)
    && node.type !== 'fact'
    && node.type !== 'agent_note'
    && node.type !== 'place'
    && node.snapshotId == null
    && node.timeSlice == null
    && node.scope == null
  const subjects = rawNodes.filter(isSubjectNode)
  const byId = new Map(subjects.map(node => [node.id, node]))
  const factCountBySubject = new Map()
  for (const node of rawNodes) {
    if (node.type !== 'fact' || blocked.has(node.id) || node.supersededBy || node.scope != null) continue
    const ownerId = text(node.about) ?? text(node.subjectId)
    if (ownerId && byId.has(ownerId)) factCountBySubject.set(ownerId, (factCountBySubject.get(ownerId) || 0) + 1)
  }
  const snapCountBySubject = new Map()
  for (const snap of list(graph?.snapshots)) {
    if (!snap || typeof snap !== 'object' || isProhibited(snap)) continue
    const ownerId = text(snap.subjectId)
    if (ownerId && byId.has(ownerId)) snapCountBySubject.set(ownerId, (snapCountBySubject.get(ownerId) || 0) + 1)
  }
  const edgeCountBySubject = new Map()
  for (const edge of list(graph?.edges)) {
    if (!edge || typeof edge !== 'object' || isProhibited(edge)) continue
    for (const end of [edge.source, edge.target]) {
      if (text(end) && byId.has(end)) edgeCountBySubject.set(end, (edgeCountBySubject.get(end) || 0) + 1)
    }
  }
  const buckets = new Map()
  for (const node of subjects) {
    const keys = new Set([text(node.label), ...list(node.aliases).map(text)].filter(Boolean).map(normalizeSubjectKey).filter(Boolean))
    for (const key of keys) {
      if (!buckets.has(key)) buckets.set(key, new Set())
      buckets.get(key).add(node.id)
    }
  }
  const found = new Map()
  for (const [key, owners] of buckets) {
    if (owners.size < 2) continue
    const sortedIds = [...owners].sort()
    const id = findingId('near_duplicate_subject', key, ...sortedIds)
    if (found.has(id)) continue
    const ranked = sortedIds
      .map(subjectId => {
        const node = byId.get(subjectId)
        return {
          id: subjectId,
          label: text(node?.label) ?? subjectId,
          factCount: factCountBySubject.get(subjectId) || 0,
          snapshotCount: snapCountBySubject.get(subjectId) || 0,
          edgeCount: edgeCountBySubject.get(subjectId) || 0,
        }
      })
      .sort((a, b) => (b.factCount - a.factCount) || (b.snapshotCount - a.snapshotCount) || (b.edgeCount - a.edgeCount) || (a.id < b.id ? -1 : 1))
    const targetId = ranked[0].id
    const sourceIds = ranked.slice(1).map(item => item.id)
    found.set(id, {
      id,
      kind: 'near_duplicate_subject',
      key,
      targetId,
      sourceIds,
      subjects: ranked.map(({ id: sid, label, factCount, snapshotCount }) => ({ id: sid, label, factCount, snapshotCount })),
      refs: sortedIds,
    })
  }
  const findings = [...found.values()].sort((a, b) => (a.key === b.key ? (a.id < b.id ? -1 : 1) : a.key < b.key ? -1 : 1))
  return { findings, counts: { near_duplicate_subject: findings.length } }
}

/** Reads the store's current graph (read only) and lints it. → { status: 'ok', findings, counts } | { status: 'unavailable' } */
export async function lintOntologyStore(store) {
  let graph
  try { graph = await store?.readGraph?.() } catch { return { status: 'unavailable' } }
  if (!graph) return { status: 'unavailable' }
  return { status: 'ok', ...lintOntologyGraph(graph) }
}
