// Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE, default off): the ontology has a common layer (every concept, snapshot and edge of the graph) and
// Agent-only records (role-only facts and memos that came out of one Agent's conversations). An Agent-only record is an ordinary concept node of the
// same ontology store (no new table, user_version unchanged) whose `scope` property is { agentProfileId, agentLabel }. A node without `scope` is common.
//
// Reading: a turn's candidates are the common layer plus that turn's own Agent's records, never another Agent's. A turn without an Agent sees the common
// layer only. The filter fails closed: a node whose scope is present but malformed belongs to nobody. Seeing something is not the right to change it:
// an Agent's turn never writes to the common layer unless the person picks 'promote' on the confirmation line, or says yes when asked whether a value
// just forgotten in that Agent's own records is to be forgotten there too (sameCommonFactIds).

import { hash, randomBytes } from 'node:crypto'
import { normalizeSubjectKey } from './egdesk-ontology-lint.mjs'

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

const normForbidValue = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
// The texts a fact says its value in: as it was said, as it is shown, or its summary when it has neither.
function factTexts(node) {
  const texts = [node.value, node.displayFact].filter(v => typeof v === 'string' && v.trim())
  if (!texts.length && typeof node.summary === 'string' && node.summary.trim()) texts.push(node.summary)
  return texts
}
// What a prohibition rule hashes for a fact, after the rule's salt: [owner or common, subject, value as written or normalized], each once. A rule's hash is that of JSON.stringify([salt, owner, subject, value]).
function prohibitionTexts(node) {
  if (!isRecord(node) || node.type !== 'fact' || typeof node.id !== 'string' || !node.id) return []
  const scoped = isScoped(node)
  const owner = scoped ? scopeAgentOf(node) : null
  if (scoped && !owner) return []
  const written = new Set(factTexts(node).flatMap(v => [v.trim(), normForbidValue(v)]).filter(Boolean))
  const subjects = new Set([node.about, node.subjectId, node.aboutConceptId].filter(id => typeof id === 'string' && id))
  if (!subjects.size) subjects.add(null)
  const texts = []
  for (const about of subjects) for (const value of written) for (const scope of owner ? [owner, null] : [null]) texts.push(JSON.stringify([scope, about, value]).slice(1))
  return texts
}

// Every rule has its own salt, so a fact has to be hashed once per rule. Once is enough: how far a fact was compared is kept for the rules in their order (the store appends the new ones), under a digest of
// what it says; the words themselves are not kept, a forgotten one must not stay in memory here. What is new, a fact or a rule, is compared with what it has not met.
const COMPARED_FACTS_MAX = 50_000
const COMPARED_RULE_LISTS_MAX = 4
const comparedSalt = randomBytes(16).toString('hex')
const comparedLists = [] // last used first: { rules: [key], facts: Map(digest -> n: the first n rules do not match, or -1 - n: rule n is the first that does) }
function comparedWith(rules) {
  const at = comparedLists.findIndex(list => list.rules.every((key, i) => i >= rules.length || key === rules[i]))
  const list = at < 0 ? { rules, facts: new Map() } : comparedLists.splice(at, 1)[0]
  if (rules.length > list.rules.length) list.rules = rules
  comparedLists.unshift(list)
  comparedLists.length = Math.min(comparedLists.length, COMPARED_RULE_LISTS_MAX)
  return list.facts
}

/** Fact ids whose exact (owner, subject, value) matches an active prohibition rule (only while EGDESK_MEMBRAIN_CORRECTED_VALUES is on). */
export function prohibitedValueFactIds(graph) {
  if (graph?.correctedValues?.on !== true || !Array.isArray(graph.nodes) || !Array.isArray(graph.prohibitions)) return new Set()
  const rules = []
  for (const rule of graph.prohibitions) {
    if (!isRecord(rule) || typeof rule.salt !== 'string' || !rule.salt || !Array.isArray(rule.hashes) || !rule.hashes.length) continue
    rules.push({ key: JSON.stringify([rule.salt, rule.hashes]), head: `[${JSON.stringify(rule.salt)},`, hashes: new Set(rule.hashes) })
  }
  if (!rules.length) return new Set()
  const matched = new Set()
  const compared = comparedWith(rules.map(rule => rule.key))
  for (const node of graph.nodes) {
    const texts = prohibitionTexts(node)
    if (!texts.length) continue
    const fact = hash('sha256', comparedSalt + texts.join('\n'))
    let upTo = compared.get(fact) ?? 0
    if (upTo >= 0 && upTo < rules.length) {
      while (upTo < rules.length && !texts.some(text => rules[upTo].hashes.has(hash('sha256', rules[upTo].head + text)))) upTo += 1
      if (upTo < rules.length) upTo = -1 - upTo
      if (compared.size >= COMPARED_FACTS_MAX && !compared.has(fact)) compared.delete(compared.keys().next().value)
      compared.set(fact, upTo)
    }
    if (upTo < 0 && -1 - upTo < rules.length) matched.add(node.id)
  }
  return matched
}

/** The replaced facts of a chain one value of which the person forgot or undid (the store marks the graph while EGDESK_MEMBRAIN_CORRECTED_VALUES is on). They are kept out of AI reads (graphForAgent / conflictReadView); the ontology map keeps un-forgotten replaced records as (옛). */
export function untoldFactIds(graph) {
  if (graph?.correctedValues?.on !== true || !graph.correctedValues.broken?.length || !Array.isArray(graph.nodes)) return new Set()
  const broken = new Set(graph.correctedValues.broken)
  return new Set(graph.nodes.filter(node => isRecord(node) && node.type === 'fact' && node.supersededBy && broken.has(node.id)).map(node => node.id))
}
// The graph without the named fact ids. A change row that also speaks of another record stays (when it was said, that it was automatic), without the items and the words of the removed one.
function withoutFactIds(graph, hidden) {
  if (!isRecord(graph) || !hidden.size || !Array.isArray(graph.nodes)) return graph
  const names = value => isRecord(value) && [value.key, value.id, value.source, value.target, value.declaredBy].some(id => hidden.has(id))
  const kept = item => !names(item) && !names(item?.record)
  const logRow = row => {
    const lists = ['added', 'removed', 'changes'].filter(name => Array.isArray(row?.[name]) && !row[name].every(kept))
    if (!lists.length) return row
    const out = { ...row, ...Object.fromEntries(lists.map(name => [name, row[name].filter(kept)])) }
    if (!row.added?.some(item => item?.collection === 'nodes' && hidden.has(item.key))) return out
    if (!out.added.some(item => item?.collection === 'nodes' && item.record?.type === 'fact')) return null
    for (const field of ['about', 'summary', 'body', 'text', 'note']) delete out[field]
    out.provenance = Object.fromEntries(['scope', 'agentProfileId', 'auto', 'confirmedByPerson', 'confirmationId', 'conflict', 'turn'].filter(key => row.provenance?.[key] !== undefined).map(key => [key, row.provenance[key]]))
    return out
  }
  const byId = new Map(graph.nodes.filter(node => isRecord(node) && typeof node.id === 'string').map(node => [node.id, node]))
  const nextVisible = startId => {
    let cur = startId
    const seen = new Set()
    while (typeof cur === 'string' && cur && !seen.has(cur)) {
      seen.add(cur)
      if (!hidden.has(cur)) return byId.has(cur) ? cur : null
      cur = byId.get(cur)?.supersededBy ?? null
    }
    return null
  }
  const nodes = graph.nodes.filter(node => !hidden.has(node?.id)).map(node => {
    if (!isRecord(node) || typeof node.supersededBy !== 'string' || !hidden.has(node.supersededBy)) return node
    const target = nextVisible(node.supersededBy)
    return target && target !== node.id ? { ...node, supersededBy: target } : node
  })
  const edges = (graph.edges ?? []).filter(kept)
  return { ...graph, nodes, edges, ...(typeof graph.nodeCount === 'number' ? { nodeCount: nodes.length } : {}), ...(typeof graph.edgeCount === 'number' ? { edgeCount: edges.length } : {}),
    ...(Array.isArray(graph.membrainLog) ? { membrainLog: graph.membrainLog.map(logRow).filter(Boolean) } : {}) }
}
function withoutUntold(graph) {
  const hidden = untoldFactIds(graph)
  for (const id of prohibitedValueFactIds(graph)) hidden.add(id)
  return withoutFactIds(graph, hidden)
}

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
  let hasDirectProhibited = false
  for (const r of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
    if (!isRecord(r)) continue
    if (!isForbidLogRow(r)) {
      if (someLogValue(r, isProhibitedRecord)) hasDirectProhibited = true
      continue
    }
    hasDirectProhibited = true
    addId(r.targetId); addId(r.factId); addId(r.nodeId); addId(r.snapshotId)
    for (const list of [r.added, r.removed, r.changes]) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        addId(item?.key);
        for (const value of [item?.record, item?.before, item?.after]) {
          addId(value?.id); addId(value?.snapshotId); addId(value?.refId);
        }
      }
    }
  }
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

function isForbidLogRow(row) {
  return PROHIBITED_LOG_KINDS.has(low(row.kind)) || isProhibitedRecord(row) ||
    row.provenance?.prohibited === true || row.provenance?.forbidden === true
}

// Use the same payload shapes for the fast path, the prohibition filter and Agent visibility.
function someLogValue(row, predicate) {
  return [row.added, row.removed, row.changes].some(list => Array.isArray(list) && list.some(item =>
    isRecord(item) && [item, item.record, item.before, item.after].some(value => isRecord(value) && predicate(value))))
}

function isRedactedForbidAuditRow(row) {
  if (low(row.kind) !== 'forbid' && row.redacted !== true) return false
  if (row.provenance?.messageSnippet || row.about || row.body || row.text || row.summary || row.note) return false
  if (Array.isArray(row.provenance?.evidence) && row.provenance.evidence.some(span => span?.quote)) return false
  // The store keeps only identifiers and empty before/after patches after redaction.
  return [row.added, row.removed, row.changes].every(list => !Array.isArray(list) || list.every(item =>
    isRecord(item) && Object.keys(item).every(key => key === 'collection' || key === 'key' ||
      ((key === 'before' || key === 'after') && isRecord(item[key]) && !Object.keys(item[key]).length))))
}

function logRowTouchesIds(row, idMatch) {
  if (!isRecord(row)) return false
  const touches = value => idMatch(value.key, value.id, value.about, value.subjectId, value.snapshotId, value.refId,
    value.source, value.target, value.declaredBy, value.conceptId, value.aboutConceptId, value.factId, value.nodeId,
    value.targetId, value.sourceRef, value.targetRef, value.fromRef, value.toRef, value.supersededBy)
  return touches(row) || someLogValue(row, touches)
}

function logRowBlockedByProhibition(row, hasBlocked) {
  if (!isRecord(row) || isRedactedForbidAuditRow(row)) return false
  return isForbidLogRow(row) || someLogValue(row, isProhibitedRecord) || logRowTouchesIds(row, hasBlocked)
}

function logRowHiddenForAgent(row, agentProfileId, hiddenScopedIds) {
  if (!isRecord(row)) return false
  const provAgent = typeof row.provenance?.agentProfileId === 'string' && row.provenance.agentProfileId ? row.provenance.agentProfileId : null
  if (provAgent && provAgent !== agentProfileId) return true
  if (row.provenance?.scope === 'agent' && !provAgent) return true
  if (isScoped(row) && !nodeVisibleTo(row, agentProfileId)) return true
  if (someLogValue(row, value => !nodeVisibleTo(value, agentProfileId))) return true
  return logRowTouchesIds(row, (...vals) => vals.some(v => typeof v === 'string' && hiddenScopedIds.has(v)))
}

/**
 * stripProhibitedFromGraph(graph) → removes prohibited/tombstoned items (and their cascading edges, snapshots, occurrences,
 * relation pointers, and unredacted membrainLog entries) while preserving non-prohibited Agent-scoped records (for the Ontology window).
 * Returns the exact same graph object when nothing needs stripping.
 */
export function stripProhibitedFromGraph(graph) {
  if (!isRecord(graph)) return graph
  graph = withoutFactIds(graph, prohibitedValueFactIds(graph))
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
  graph = withoutUntold(graph)
  const { nodes, snapshots, occurrences, edges, referenceEdges, blocked, hasDirectProhibited, hasBlocked } = collectBlockedIds(graph)
  const rawLog = Array.isArray(graph?.membrainLog) ? graph.membrainLog : null
  const hasScopedLog = Boolean(rawLog && rawLog.some(row => isRecord(row) && (
    isScoped(row)
    || row.provenance?.scope === 'agent'
    || (typeof row.provenance?.agentProfileId === 'string' && row.provenance.agentProfileId)
    || someLogValue(row, isScoped)
  )))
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

/** Which of these fact ids are common facts that stand today: not an Agent's, not replaced by a later value, not forgotten. In the order given. */
export function standingCommonFactIds(graph, ids) {
  if (!ids?.length || !Array.isArray(graph?.nodes)) return []
  const standing = new Set(graphForAgent(graph).nodes.filter(node => isRecord(node) && node.type === 'fact' && !isScoped(node) && !node.supersededBy).map(node => node.id))
  return ids.filter(id => standing.has(id))
}

/**
 * sameCommonFactIds(graph, factIds) → the standing common facts that hold the same value about the same thing as one of these Agent-only facts, in store order.
 * The value: as a prohibition compares it, and a closing full stop does not count. The thing: the same concept, or one of the same name or alias. What is new in an Agent's
 * conversation becomes a concept of that Agent, so the same thing told elsewhere is another concept. The same words about another thing ('50만 원') are another memory.
 */
export function sameCommonFactIds(graph, factIds) {
  if (!factIds?.length) return []
  const nodes = (Array.isArray(graph?.nodes) ? graph.nodes : []).filter(isRecord), byId = new Map(nodes.map(node => [node.id, node]))
  const keysOf = node => {
    const ids = [node.about, node.subjectId, node.aboutConceptId].filter(id => typeof id === 'string' && id)
    const names = ids.map(id => byId.get(id)).filter(Boolean).flatMap(thing => [thing.label, ...(Array.isArray(thing.aliases) ? thing.aliases : [])]).map(normalizeSubjectKey).filter(Boolean)
    const things = ids.length ? [...ids.map(id => `id:${id}`), ...names.map(name => `name:${name}`)] : ['']
    const values = factTexts(node).map(text => normForbidValue(text).replace(/[\s.!。]+$/u, '')).filter(Boolean)
    return new Set(things.flatMap(thing => values.map(value => JSON.stringify([thing, value]))))
  }
  const own = new Set(factIds.map(id => byId.get(id)).filter(node => node?.type === 'fact' && scopeAgentOf(node)).flatMap(node => [...keysOf(node)]))
  if (!own.size) return []
  return standingCommonFactIds(graph, nodes.filter(node => node.type === 'fact' && !isScoped(node) && [...keysOf(node)].some(key => own.has(key))).map(node => node.id))
}

/** The Agent-only records of a graph for the ontology window: [{ id, label, agentProfileId, agentLabel, about, body }] in store order. */
export function agentRecordsOf(graph) {
  const hidden = prohibitedValueFactIds(graph)
  const { nodes, hasBlocked } = collectBlockedIds(graph)
  return nodes.filter(node => isScoped(node) && !isProhibitedRecord(node) && !hidden.has(node.id) && !hasBlocked(node.id, node.about, node.subjectId, node.aboutConceptId, node.partId, node.targetId, node.snapshotId)).map(node => ({
    id: String(node.id ?? ''), label: String(node.label ?? node.id ?? ''), agentProfileId: scopeAgentOf(node),
    agentLabel: isRecord(node.scope) && typeof node.scope.agentLabel === 'string' && node.scope.agentLabel ? node.scope.agentLabel : null,
    about: typeof node.about === 'string' ? node.about : null, body: typeof node.body === 'string' ? node.body : '',
  }))
}

const LAST_TIME = 8.64e15 // the last moment a Date can hold: everything was said before it
const timeOf = value => { const time = typeof value === 'number' ? value : Date.parse(value); return Number.isFinite(time) ? time : null }
const nodeKeys = items => (Array.isArray(items) ? items.filter(item => isRecord(item) && item.collection === 'nodes').map(item => item.key) : [])
const rowAgent = row => (row?.provenance?.scope === 'agent' && typeof row.provenance.agentProfileId === 'string' ? row.provenance.agentProfileId : null)

// The runs a change was written from: the turn it was said in, or the turns the dream read. What came from a conversation without naming its run stands there as no run; a change on the memory map has none at all.
const isRun = run => typeof run === 'string' && run !== ''
const sourcesOf = ({ provenance }) => [...(provenance?.turn ? [provenance.turn.runId] : []), ...(Array.isArray(provenance?.turnIds) ? provenance.turnIds.length ? provenance.turnIds : [null] : [])]
const runsOf = rows => rows.flatMap(sourcesOf).filter(isRun)

/**
 * forgottenTalkOf(graph, { agentId, spokenAt }) → { afterTs, runIds, spans }: what of the talk in an Agent's other rooms must not be carried along. It only reads, whether EGDESK_MEMBRAIN_CORRECTED_VALUES is on or not.
 * afterTs: ms, when anything was last forgotten or undone (0 = never). What the person asked at or before it stays behind, with its answer, however late the answer came.
 * runIds: the runs (provenance.turn.runId, or turnIds of what the dream wrote) that said a value corrected, forgotten or undone since.
 * spans: [{ fromTs, toTs }], one for each value corrected since: from when it was first said to just before it was corrected. Whatever was asked or answered in that time may repeat it, whichever run it was, so it stays
 * behind too; what came before the value, the words that corrected it (toTs itself) and later talk do not. A span that ends by afterTs is left out: all of it stays behind already.
 * spokenAt: (Set of runs) → Map(run → { firstTs, lastTs }), when the person's words of a run were stored (egdesk-chat-store.mjs runsSpokenAt). Memory is written after the words it comes from, so without it the time
 * of the change counts. What cannot be told exactly makes the span longer, never shorter: an unknown start is the beginning, an unknown end is the time of the change.
 * agentId: only what is common or that Agent's own counts; without it everything does. A record whose Agent is not known any more counts for every Agent.
 * The store writes the time of a forgetting, and the run of a value, only into the change log, and the log keeps its last lines only. For a prohibition or a replaced value whose line is gone, everything up to the oldest
 * line left counts. With no readable time at all everything counts (LAST_TIME), until a next change writes one.
 */
export function forgottenTalkOf(graph, options) {
  const agentId = typeof options?.agentId === 'string' && options.agentId ? options.agentId : null
  const log = Array.isArray(graph?.membrainLog) ? graph.membrainLog.filter(isRecord) : []
  const writers = new Map() // node id → the log lines that wrote it
  for (const row of log) for (const id of nodeKeys(row.added)) writers.set(id, [...(writers.get(id) ?? []), row])
  const counts = owner => !agentId || !owner || owner === agentId
  const ownerOf = id => rowAgent(writers.get(id)?.[0])
  const lineTime = index => { for (const row of log.slice(index)) { const time = timeOf(row.at); if (time !== null) return time } return LAST_TIME }
  const gone = new Set(), rows = new Set(), corrected = []
  let afterTs = 0
  const upTo = time => { afterTs = Math.max(afterTs, time) }

  for (const [index, row] of log.entries()) {
    if (isForbidLogRow(row)) {
      if (!counts(ownerOf(row.targetId))) continue
      upTo(lineTime(index))
      for (const id of [row.targetId, ...nodeKeys(row.removed)]) gone.add(id)
    } else if (row.revertedAt && counts(rowAgent(row))) {
      upTo(timeOf(row.revertedAt) ?? LAST_TIME)
      rows.add(row)
    }
  }
  for (const rule of Array.isArray(graph?.prohibitions) ? graph.prohibitions : []) {
    if (!isRecord(rule) && (typeof rule !== 'string' || !rule)) continue
    const { factId: id, at } = isRecord(rule) ? rule : { factId: rule }
    if (!counts(ownerOf(id))) continue
    upTo(timeOf(at) ?? lineTime(0)) // a forgetting whose own line is still there is later than the oldest line
    gone.add(id)
  }
  for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (!isRecord(node) || !(node.supersededBy || node.revertedAt) || !counts(scopeAgentOf(node))) continue
    if (node.revertedAt) upTo(timeOf(node.revertedAt) ?? LAST_TIME)
    if (node.supersededBy && !node.revertedAt && log.length) corrected.push(node)
    if (writers.has(node.id)) gone.add(node.id)
    else if (log.length) upTo(lineTime(0)) // a graph without any log line was never changed: its replaced values came with it, nobody said them
  }

  for (const id of gone) for (const row of writers.get(id) ?? []) rows.add(row)
  const values = corrected.map(node => {
    const replaces = row => Array.isArray(row.changes) && row.changes.some(change => change?.collection === 'nodes' && change.key === node.id && change.after?.supersededBy)
    const index = log.findLastIndex(replaces), row = log[index] ?? writers.get(node.supersededBy)?.[0]
    const at = timeOf(node.supersededAt) ?? lineTime(row ? log.indexOf(row) : 0)
    // The line may be of an earlier change of the same value: only one of that very time says whose words corrected it.
    return { at, saidIn: writers.get(node.id) ?? null, correctedIn: row && (!node.supersededAt || timeOf(row.at) === at) ? runsOf([row]) : [] }
  })
  const spoken = values.length && typeof options?.spokenAt === 'function' ? options.spokenAt(new Set(values.flatMap(value => [...runsOf(value.saidIn ?? []), ...value.correctedIn]))) : null
  const spans = []
  for (const { at, saidIn, correctedIn } of values) {
    const starts = (saidIn ?? []).flatMap(row => {
      const runs = sourcesOf(row)
      return runs.length && (spoken || !runs.every(isRun)) ? runs.map(run => spoken?.get(run)?.firstTs ?? 0) : [timeOf(row.at) ?? 0]
    })
    const fromTs = starts.length ? Math.min(...starts) : 0
    const said = correctedIn.length && spoken ? Math.max(...correctedIn.map(run => spoken.get(run)?.lastTs ?? at)) : at
    const toTs = said > fromTs ? Math.min(said, at) : at
    if (toTs > afterTs) spans.push({ fromTs, toTs })
  }
  return { afterTs, runIds: new Set(runsOf([...rows])), spans }
}
