// Ontology lint (round o, lane ONTOLINT; flag EGDESK_ONTOLOGY_LINT, default off, read by the bridge, capability ontologyLint).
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

/** graph (the store's readGraph() result) → { findings: [{ id, kind, subject, refs, detail }], counts } (never throws on a malformed graph; unreadable parts are skipped) */
export function lintOntologyGraph(graph) {
  const isObject = item => item !== null && typeof item === 'object'
  const nodes = list(graph?.nodes).filter(node => text(node?.id)), edges = list(graph?.edges).filter(isObject), snapshots = list(graph?.snapshots).filter(isObject)
  const occurrences = list(graph?.occurrences).filter(isObject), referenceEdges = list(graph?.referenceEdges).filter(isObject)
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
        touch(node.id, target)
        if (!concepts.has(target)) missing(node.id, `relations.${relation}`, String(target), `node:${node.id}`)
        else if (target === node.id) add('self_relation', node.id, [node.id], `relations.${relation}`, 'relations', node.id, relation)
        if (seen.has(target)) add('duplicate_relation', node.id, [String(target)], `relations.${relation}`, 'relations', node.id, relation, String(target))
        seen.add(target)
      }
    }
    const mapSeen = new Set()
    for (const edge of list(node.relationEdges).filter(isObject)) {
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
  const cycleSeen = new Set()
  for (const occurrence of byRef.values()) {
    const path = new Set()
    let current = occurrence
    while (current && !path.has(current.refId)) { path.add(current.refId); current = byRef.get(current.parentRef) }
    if (current && !cycleSeen.has(current.refId)) {
      const loop = []; let step = current
      do { loop.push(step.refId); step = byRef.get(step.parentRef) } while (step && step !== current)
      for (const ref of loop) cycleSeen.add(ref)
      const first = [...loop].sort()[0]
      add('parent_cycle', first, loop.sort(), 'occurrences.parentRef', first)
    }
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

/** Reads the store's current graph (read only) and lints it. → { status: 'ok', findings, counts } | { status: 'unavailable' } */
export async function lintOntologyStore(store) {
  let graph
  try { graph = await store?.readGraph?.() } catch { return { status: 'unavailable' } }
  if (!graph) return { status: 'unavailable' }
  return { status: 'ok', ...lintOntologyGraph(graph) }
}
