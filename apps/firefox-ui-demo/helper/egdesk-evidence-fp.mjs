import { createHash } from 'node:crypto'
import { candidatesFromOntologyGraph, isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { leftOutIds } from './egdesk-memory-expiry.mjs'

// Provisional (default off; owner approval required before any UI/product naming).
// Records only identifier, version fingerprint (revision/hash), source identifier and allowed scope
// for selected ontology items, plus per-call appliedRevision, allowedEvidenceIds and rejectedEvidence
// (identifier + fixed reason code only). Never copies raw body, summary or title text.
export const ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG = 'EGDESK_ONTOLOGY_EVIDENCE_FINGERPRINT'
export const ontologyEvidenceFingerprintOn = (env = process.env) => env?.[ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG] === 'on'

export const ONTOLOGY_EVIDENCE_FINGERPRINT_REJECT_REASONS = Object.freeze([
  'scope_mismatch',
  'malformed_scope',
  'self_description_excluded',
  'superseded_excluded',
  'expired_excluded',
  'forged_candidate',
  'forged_client_source',
  'consent_or_scope_denied',
  'over_item_limit',
  'unreadable_or_over_budget',
  'advisory_not_attached',
  'not_attached',
  'not_dispatched',
  'not_delivered',
  'revoked_or_unavailable',
  'already_held_pruned',
])
const REJECT_REASON_SET = new Set(ONTOLOGY_EVIDENCE_FINGERPRINT_REJECT_REASONS)
const MAX_REJECTED_EVIDENCE = 200
const SAFE_EVIDENCE_ID = /^[A-Za-z0-9._:-]{1,160}$/

const ONTOLOGY_FINGERPRINTS = new WeakMap()
const ONTOLOGY_COLLECTION_META = new WeakMap()
const CANDIDATE_COLLECTION_META = new WeakMap()
const text = value => (typeof value === 'string' ? value.trim() : '')
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256Hex = value => createHash('sha256').update(value).digest('hex')
const isOntologyRef = value => typeof value === 'string' && (value.startsWith('ontology:') || value.startsWith('ontology-snapshot:'))

/** Sanitize an evidence identifier so malformed or crafted ids never leak raw text or memrow handles. */
export function safeOntologyEvidenceFingerprintId(rawId) {
  const s = text(rawId)
  if (!s || s.startsWith('memrow:')) {
    let rawText = ''
    try { rawText = typeof rawId === 'string' ? rawId : String(rawId ?? '') } catch { rawText = '[unstringifiable]' }
    return `invalid-id:${sha256Hex(rawText).slice(0, 16)}`
  }
  return SAFE_EVIDENCE_ID.test(s) ? s : `invalid-id:${sha256Hex(s).slice(0, 16)}`
}

function stableFingerprintJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableFingerprintJson).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableFingerprintJson(value[k])}`).join(',')}}`
  return JSON.stringify(value ?? null)
}

const explicitRevisionOf = value => {
  if (typeof value === 'string' && value.trim() && value.trim().length <= 64) return value.trim()
  if (Number.isSafeInteger(value)) return String(value)
  return null
}

const isScopedRecord = item => record(item) && item.scope !== undefined && item.scope !== null
const scopeAgentIdOf = item => (isScopedRecord(item) && record(item.scope) && typeof item.scope.agentProfileId === 'string' && item.scope.agentProfileId ? item.scope.agentProfileId : null)
const scopeVisibleTo = (item, agentId) => !isScopedRecord(item) || (typeof agentId === 'string' && agentId !== '' && scopeAgentIdOf(item) === agentId)

function fingerprintForCandidate(rawGraph, candidate, agentId) {
  if (!record(rawGraph) || !record(candidate) || typeof candidate.id !== 'string') return null
  const ref = candidate.id
  let loadedBody = null
  if (typeof candidate.loadText === 'function') {
    try { loadedBody = candidate.loadText() } catch { loadedBody = null }
  }
  if (ref.startsWith('ontology:')) {
    const nodeId = ref.slice('ontology:'.length)
    const node = (Array.isArray(rawGraph.nodes) ? rawGraph.nodes : []).find(item => record(item) && item.id === nodeId)
    if (!node || !scopeVisibleTo(node, agentId)) return null
    const scoped = isScopedRecord(node)
    const ownerAgent = scoped ? scopeAgentIdOf(node) : null
    if (scoped && !ownerAgent) return null
    const scope = { visibility: scoped ? 'agent' : 'common', agentProfileId: ownerAgent }
    const source = text(node.path) ? clip(text(node.path), 300) : 'ontology:store'
    const explicitRev = explicitRevisionOf(node.revision)
    const canonical = {
      id: ref,
      kind: 'node',
      label: typeof node.label === 'string' ? node.label : null,
      type: typeof node.type === 'string' ? node.type : null,
      layer: typeof node.layer === 'string' ? node.layer : null,
      timeSlice: typeof node.timeSlice === 'string' ? node.timeSlice : null,
      status: typeof node.snapshotStatus === 'string' ? node.snapshotStatus : (typeof node.status === 'string' ? node.status : null),
      at: typeof node.at === 'string' ? node.at : null,
      path: typeof node.path === 'string' ? node.path : null,
      snapshotId: typeof node.snapshotId === 'string' ? node.snapshotId : null,
      summary: typeof candidate.summary === 'string' ? candidate.summary : (typeof node.summary === 'string' ? node.summary : null),
      body: typeof loadedBody === 'string' ? loadedBody : (typeof node.body === 'string' ? node.body : null),
      scope,
      nodeRevision: explicitRev,
      updatedAt: typeof node.updatedAt === 'string' || Number.isSafeInteger(node.updatedAt) ? String(node.updatedAt) : null,
    }
    const hash = sha256Hex(stableFingerprintJson(canonical))
    const revision = explicitRev ? `${explicitRev}:${hash.slice(0, 16)}` : hash
    return { id: ref, kind: 'node', revision, hash, source, scope }
  }
  if (ref.startsWith('ontology-snapshot:')) {
    const snapshotId = ref.slice('ontology-snapshot:'.length)
    const snapshot = (Array.isArray(rawGraph.snapshots) ? rawGraph.snapshots : []).find(item => record(item) && item.snapshotId === snapshotId)
    if (!snapshot || !scopeVisibleTo(snapshot, agentId)) return null
    const scoped = isScopedRecord(snapshot)
    const ownerAgent = scoped ? scopeAgentIdOf(snapshot) : null
    if (scoped && !ownerAgent) return null
    const scope = { visibility: scoped ? 'agent' : 'common', agentProfileId: ownerAgent }
    const source = text(snapshot.sourcePath) ? clip(text(snapshot.sourcePath), 300) : 'ontology:store'
    const explicitRev = explicitRevisionOf(snapshot.revision)
    const occurrences = (Array.isArray(rawGraph.occurrences) ? rawGraph.occurrences : [])
      .filter(item => record(item) && item.snapshotId === snapshotId)
      .map(item => ({
        refId: item.refId ?? null,
        conceptId: item.conceptId ?? null,
        label: typeof item.label === 'string' ? item.label : null,
        relation: typeof item.relation === 'string' ? item.relation : null,
        parentRef: item.parentRef ?? null,
      }))
    const canonical = {
      id: ref,
      kind: 'snapshot',
      label: typeof snapshot.label === 'string' ? snapshot.label : null,
      timeSlice: typeof snapshot.timeSlice === 'string' ? snapshot.timeSlice : null,
      status: typeof snapshot.status === 'string' ? snapshot.status : null,
      continuesFrom: typeof snapshot.continuesFrom === 'string' ? snapshot.continuesFrom : null,
      sourcePath: typeof snapshot.sourcePath === 'string' ? snapshot.sourcePath : null,
      scope,
      snapshotRevision: explicitRev,
      updatedAt: typeof snapshot.updatedAt === 'string' || Number.isSafeInteger(snapshot.updatedAt) ? String(snapshot.updatedAt) : null,
      occurrences,
      ...(typeof loadedBody === 'string' ? { snapshotParts: loadedBody } : {}),
    }
    const hash = sha256Hex(stableFingerprintJson(canonical))
    const revision = explicitRev ? `${explicitRev}:${hash.slice(0, 16)}` : hash
    return { id: ref, kind: 'snapshot', revision, hash, source, scope }
  }
  return null
}

/**
 * Compute a deterministic call-time ontology revision fingerprint over the scoped graph
 * visible to this turn's Agent only (never hashes other Agents' private records).
 * Never returns raw text.
 */
export function ontologyEvidenceFingerprintAppliedRevision(rawGraph, agentScope = null, candidateById = null) {
  if (!record(rawGraph)) return null
  const agentId = typeof agentScope?.agentProfileId === 'string' && agentScope.agentProfileId ? agentScope.agentProfileId : null
  const explicitRev = explicitRevisionOf(rawGraph.revision ?? rawGraph.version)
  const visibleNodeIds = new Set()
  const visibleNodes = []
  for (const node of Array.isArray(rawGraph.nodes) ? rawGraph.nodes : []) {
    if (!record(node) || typeof node.id !== 'string') continue
    if (!scopeVisibleTo(node, agentId)) continue
    if (isScopedRecord(node) && !scopeAgentIdOf(node)) continue
    const ref = `ontology:${node.id}`
    const candidate = candidateById?.get(ref) ?? { id: ref }
    const fp = ONTOLOGY_FINGERPRINTS.get(candidate) ?? fingerprintForCandidate(rawGraph, candidate, agentId)
    if (!fp) continue
    visibleNodeIds.add(node.id)
    visibleNodes.push({ id: node.id, hash: fp.hash, revision: fp.revision })
  }
  visibleNodes.sort((a, b) => a.id.localeCompare(b.id))

  const visibleSnapshots = []
  for (const snapshot of Array.isArray(rawGraph.snapshots) ? rawGraph.snapshots : []) {
    if (!record(snapshot) || typeof snapshot.snapshotId !== 'string') continue
    if (!scopeVisibleTo(snapshot, agentId)) continue
    if (isScopedRecord(snapshot) && !scopeAgentIdOf(snapshot)) continue
    const ref = `ontology-snapshot:${snapshot.snapshotId}`
    const candidate = candidateById?.get(ref) ?? { id: ref }
    const fp = ONTOLOGY_FINGERPRINTS.get(candidate) ?? fingerprintForCandidate(rawGraph, candidate, agentId)
    if (!fp) continue
    visibleSnapshots.push({ id: snapshot.snapshotId, hash: fp.hash, revision: fp.revision })
  }
  visibleSnapshots.sort((a, b) => a.id.localeCompare(b.id))

  const visibleEdges = []
  for (const edge of Array.isArray(rawGraph.edges) ? rawGraph.edges : []) {
    if (!record(edge) || typeof edge.source !== 'string' || typeof edge.target !== 'string') continue
    if (!visibleNodeIds.has(edge.source) || !visibleNodeIds.has(edge.target)) continue
    visibleEdges.push({ source: edge.source, target: edge.target, relation: typeof edge.relation === 'string' ? edge.relation : null })
  }
  visibleEdges.sort((a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || String(a.relation ?? '').localeCompare(String(b.relation ?? '')))

  const canonical = {
    graphRevision: explicitRev,
    updatedAt: typeof rawGraph.updatedAt === 'string' || Number.isSafeInteger(rawGraph.updatedAt) ? String(rawGraph.updatedAt) : null,
    nodes: visibleNodes,
    snapshots: visibleSnapshots,
    edges: visibleEdges,
  }
  const hash = sha256Hex(stableFingerprintJson(canonical))
  return explicitRev ? `${explicitRev}:${hash.slice(0, 16)}` : hash
}

function collectGraphRejections(rawGraph, candidates, agentId, opts = {}) {
  if (!record(rawGraph)) return []
  const allowedIds = new Set((Array.isArray(candidates) ? candidates : []).map(c => c?.id).filter(Boolean)), leftOut = leftOutIds(rawGraph, opts)
  const out = []
  for (const node of Array.isArray(rawGraph.nodes) ? rawGraph.nodes : []) {
    if (!record(node) || typeof node.id !== 'string') continue
    const ref = safeOntologyEvidenceFingerprintId(`ontology:${node.id}`)
    if (isScopedRecord(node)) {
      const owner = scopeAgentIdOf(node)
      if (!owner) { out.push({ id: ref, reason: 'malformed_scope' }); continue }
      if (!agentId || owner !== agentId) { out.push({ id: ref, reason: 'scope_mismatch' }); continue }
    }
    if (opts?.selfSkip === true && isOntologySelfDescription(node)) {
      out.push({ id: ref, reason: 'self_description_excluded' })
      continue
    }
    if (leftOut.has(node.id)) {
      out.push({ id: ref, reason: 'expired_excluded' })
    } else if (opts?.conflictRead === true && !allowedIds.has(`ontology:${node.id}`)) {
      out.push({ id: ref, reason: 'superseded_excluded' })
    }
  }
  for (const snapshot of Array.isArray(rawGraph.snapshots) ? rawGraph.snapshots : []) {
    if (!record(snapshot) || typeof snapshot.snapshotId !== 'string') continue
    if (!isScopedRecord(snapshot)) continue
    const ref = safeOntologyEvidenceFingerprintId(`ontology-snapshot:${snapshot.snapshotId}`)
    const owner = scopeAgentIdOf(snapshot)
    if (!owner) out.push({ id: ref, reason: 'malformed_scope' })
    else if (!agentId || owner !== agentId) out.push({ id: ref, reason: 'scope_mismatch' })
  }
  return out
}

/** Attach non-forged fingerprint metadata and call-level revision/rejection metadata to collected ontology candidates in WeakMaps. */
export function attachOntologyEvidenceFingerprints(rawGraph, candidates, agentScope = null, opts = {}) {
  if (!Array.isArray(candidates) || !record(rawGraph)) return candidates
  const agentId = typeof agentScope?.agentProfileId === 'string' && agentScope.agentProfileId ? agentScope.agentProfileId : null
  const candidateById = new Map()
  for (const candidate of candidates) {
    if (candidate && typeof candidate.id === 'string') candidateById.set(candidate.id, candidate)
    const fp = fingerprintForCandidate(rawGraph, candidate, agentId)
    if (fp) ONTOLOGY_FINGERPRINTS.set(candidate, Object.freeze({ ...fp, scope: Object.freeze({ ...fp.scope }) }))
  }
  const appliedRevision = ontologyEvidenceFingerprintAppliedRevision(rawGraph, agentScope, candidateById)
  const rejected = Object.freeze(collectGraphRejections(rawGraph, candidates, agentId, opts).map(r => Object.freeze({ id: r.id, reason: r.reason })))
  const meta = Object.freeze({ appliedRevision, rejected })
  ONTOLOGY_COLLECTION_META.set(candidates, meta)
  for (const candidate of candidates) {
    if (ONTOLOGY_FINGERPRINTS.has(candidate)) CANDIDATE_COLLECTION_META.set(candidate, meta)
  }
  return candidates
}

/** Bind ontology collection revision/rejection metadata onto the combined candidate list and note denied/forged request selections. */
export function bindOntologyEvidenceFingerprintCollection(candidates, ontologyList, { body = null } = {}) {
  if (!Array.isArray(candidates)) return candidates
  const base = (Array.isArray(ontologyList) ? ONTOLOGY_COLLECTION_META.get(ontologyList) : null) ?? { appliedRevision: null, rejected: [] }
  const rejected = [...base.rejected]
  const seen = new Set(rejected.map(r => `${r.id}\u0000${r.reason}`))
  const push = (id, reason) => {
    if (!REJECT_REASON_SET.has(reason) || rejected.length >= MAX_REJECTED_EVIDENCE) return
    const safeId = safeOntologyEvidenceFingerprintId(id)
    const key = `${safeId}\u0000${reason}`
    if (seen.has(key)) return
    seen.add(key)
    rejected.push(Object.freeze({ id: safeId, reason }))
  }
  const presentIds = new Set(candidates.map(c => c?.id).filter(Boolean))
  for (const [field, list] of [['selectedSources', body?.selectedSources], ['attachments', body?.attachments]]) {
    if (!Array.isArray(list)) continue
    for (const [index, item] of list.entries()) {
      if (!record(item)) continue
      const rawId = text(item.id)
      if (rawId.startsWith('memrow:') || item.kind === 'memory-evidence') {
        const expectedId = field === 'selectedSources' ? `memory-selection:${index}` : `memory-attachment:${index}`
        if (field !== 'selectedSources' || !presentIds.has(expectedId)) push(expectedId, 'consent_or_scope_denied')
      } else if (isOntologyRef(rawId) || item.kind === 'ontology') {
        push(rawId || `client-ontology:${index}`, 'forged_client_source')
      }
    }
  }
  const meta = Object.freeze({ appliedRevision: base.appliedRevision ?? null, rejected: Object.freeze(rejected) })
  ONTOLOGY_COLLECTION_META.set(candidates, meta)
  for (const candidate of candidates) {
    if (ONTOLOGY_FINGERPRINTS.has(candidate)) CANDIDATE_COLLECTION_META.set(candidate, meta)
  }
  return candidates
}

/** Return the non-forged collection metadata (appliedRevision + pre-filter rejections) bound to collected candidates, or null. */
export function ontologyEvidenceFingerprintCollectionOf(collected) {
  if (!collected || typeof collected !== 'object') return null
  const direct = ONTOLOGY_COLLECTION_META.get(collected)
  if (direct) return direct
  if (Array.isArray(collected)) {
    for (const candidate of collected) {
      const fromItem = candidate && typeof candidate === 'object' ? CANDIDATE_COLLECTION_META.get(candidate) : null
      if (fromItem) return fromItem
    }
  }
  return null
}

/**
 * Assemble the per-call ontology evidence record (O-8 ontologyEvidence + O-23 appliedRevision,
 * allowedEvidenceIds, rejectedEvidence). Identifiers, hashes, scope/source and fixed reason codes only.
 */
export function buildOntologyEvidenceFingerprintCallRecord({
  appliedRevision = null,
  initialRejected = [],
  selected = [],
  dropped = [],
  ontologyFingerprints = null,
  attached = false,
  mode = null,
  reason = null,
  contextDispatched = true,
  deliveredKeys = null,
  turnAgent = null,
  channel = 'unknown',
} = {}) {
  const ontologyEvidence = []
  const allowedEvidenceIds = []
  const rejectedEvidence = []
  const seenAllowed = new Set()
  const seenRejectedPairs = new Set()
  const seenRejectedIds = new Set()

  const addRejected = (rawId, code) => {
    if (!REJECT_REASON_SET.has(code) || rejectedEvidence.length >= MAX_REJECTED_EVIDENCE) return
    const safeId = safeOntologyEvidenceFingerprintId(rawId)
    const pairKey = `${safeId}\u0000${code}`
    if (seenRejectedPairs.has(pairKey)) return
    seenRejectedPairs.add(pairKey)
    seenRejectedIds.add(safeId)
    rejectedEvidence.push({ id: safeId, reason: code })
  }

  for (const entry of Array.isArray(initialRejected) ? initialRejected : []) {
    if (record(entry) && typeof entry.id === 'string' && typeof entry.reason === 'string') {
      addRejected(entry.id, entry.reason)
    }
  }
  for (const entry of Array.isArray(dropped) ? dropped : []) {
    if (record(entry) && isOntologyRef(entry.id) && typeof entry.reason === 'string') {
      addRejected(entry.id, entry.reason)
    }
  }

  const fpMap = ontologyFingerprints instanceof Map ? ontologyFingerprints : null
  const delivered = deliveredKeys instanceof Map ? deliveredKeys : null
  for (const item of Array.isArray(selected) ? selected : []) {
    const id = item?.id
    if (!isOntologyRef(id) || seenAllowed.has(id)) continue
    const meta = fpMap?.get(id) ?? null
    if (!meta) {
      const safeId = safeOntologyEvidenceFingerprintId(id)
      if (!seenRejectedIds.has(safeId)) addRejected(safeId, 'forged_candidate')
      continue
    }
    if (!record(meta.scope) || (meta.scope.visibility !== 'common' && meta.scope.visibility !== 'agent')) {
      addRejected(meta.id ?? id, 'malformed_scope')
      continue
    }
    if (meta.scope.visibility === 'agent' && (typeof meta.scope.agentProfileId !== 'string' || !meta.scope.agentProfileId || typeof turnAgent !== 'string' || !turnAgent || meta.scope.agentProfileId !== turnAgent)) {
      addRejected(meta.id ?? id, 'scope_mismatch')
      continue
    }
    if (!attached) {
      addRejected(meta.id ?? id, mode === 'advisory' ? 'advisory_not_attached' : (reason === 'evidence_unavailable' ? 'revoked_or_unavailable' : 'not_attached'))
      continue
    }
    if (contextDispatched === false) {
      addRejected(meta.id ?? id, 'not_dispatched')
      continue
    }
    if (delivered && !delivered.has(id)) {
      addRejected(meta.id ?? id, 'not_delivered')
      continue
    }
    seenAllowed.add(id)
    const safeId = safeOntologyEvidenceFingerprintId(meta.id)
    const scope = {
      visibility: meta.scope.visibility,
      agentProfileId: typeof meta.scope.agentProfileId === 'string' && meta.scope.agentProfileId ? meta.scope.agentProfileId : null,
      turnAgentProfileId: typeof turnAgent === 'string' && turnAgent ? turnAgent : null,
      channel: typeof channel === 'string' && channel ? channel : 'unknown',
    }
    ontologyEvidence.push({
      id: safeId,
      kind: meta.kind,
      revision: meta.revision,
      hash: meta.hash,
      source: meta.source,
      scope,
    })
    allowedEvidenceIds.push({
      id: safeId,
      kind: meta.kind,
      revision: meta.revision,
      source: meta.source,
      scope: { ...scope },
    })
  }

  const normalizedRevision = typeof appliedRevision === 'string' && appliedRevision.trim() && appliedRevision.length <= 128 ? appliedRevision.trim() : null
  return {
    ontologyEvidence,
    appliedRevision: normalizedRevision,
    allowedEvidenceIds,
    rejectedEvidence,
  }
}

const boundedToken = (value, max = 128) => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max && !/[\r\n\0]/.test(trimmed) ? trimmed : null
}

/** Sanitize a persisted per-call ontology evidence record into strictly closed identifier/metadata fields, or null. */
export function sanitizeOntologyEvidenceFingerprintCallRecord(detail) {
  if (!record(detail)) return null
  const hasAny = Object.hasOwn(detail, 'appliedRevision') || Object.hasOwn(detail, 'allowedEvidenceIds') || Object.hasOwn(detail, 'rejectedEvidence')
  if (!hasAny) return null
  const appliedRevision = boundedToken(detail.appliedRevision, 128)
  const allowedEvidenceIds = Array.isArray(detail.allowedEvidenceIds)
    ? detail.allowedEvidenceIds
      .filter(e => record(e) && typeof e.id === 'string' && typeof e.kind === 'string' && boundedToken(e.revision, 128) !== null && typeof e.source === 'string' && !/[\r\n\0]/.test(e.source) && record(e.scope))
      .slice(0, MAX_REJECTED_EVIDENCE)
      .map(e => ({
        id: safeOntologyEvidenceFingerprintId(e.id),
        kind: e.kind === 'snapshot' ? 'snapshot' : 'node',
        revision: boundedToken(e.revision, 128),
        source: clip(e.source.trim(), 300),
        scope: {
          visibility: e.scope.visibility === 'agent' ? 'agent' : 'common',
          agentProfileId: boundedToken(e.scope.agentProfileId, 128),
          turnAgentProfileId: boundedToken(e.scope.turnAgentProfileId, 128),
          channel: boundedToken(e.scope.channel, 128) ?? 'unknown',
        },
      }))
    : []
  const rejectedEvidence = Array.isArray(detail.rejectedEvidence)
    ? detail.rejectedEvidence
      .filter(e => record(e) && typeof e.id === 'string' && typeof e.reason === 'string' && REJECT_REASON_SET.has(e.reason))
      .slice(0, MAX_REJECTED_EVIDENCE)
      .map(e => ({ id: safeOntologyEvidenceFingerprintId(e.id), reason: e.reason }))
    : []
  return { appliedRevision, allowedEvidenceIds, rejectedEvidence }
}

/**
 * Compute identifier, version fingerprint (revision/hash), source identifier and allowed scope
 * for one ontology item in a scoped graph. Returns null when absent, hidden or unauthorized.
 * Never returns raw body, summary or title text.
 */
export function ontologyItemFingerprint(rawGraph, ref, { selfSkip = false, agentScope = null, snapshotParts = false, conflictRead = false, excludeExpired = false, nowMs = Date.now() } = {}) {
  if (!record(rawGraph) || typeof ref !== 'string' || !(ref.startsWith('ontology:') || ref.startsWith('ontology-snapshot:'))) return null
  const agentId = typeof agentScope?.agentProfileId === 'string' && agentScope.agentProfileId ? agentScope.agentProfileId : null
  const list = candidatesFromOntologyGraph(rawGraph, {
    selfSkip: selfSkip === true,
    ...(snapshotParts === true ? { snapshotParts: true } : {}),
    ...(conflictRead === true ? { conflictRead: true } : {}),
    ...(excludeExpired === true ? { excludeExpired: true, nowMs } : {}),
    ...(agentId ? { agentScope: { agentProfileId: agentId } } : {}),
  })
  const candidate = list.find(item => item.id === ref)
  return candidate ? fingerprintForCandidate(rawGraph, candidate, agentId) : null
}

/** Return the non-forged ontology fingerprint metadata bound to a collected candidate, or null. */
export function ontologyEvidenceMetaOf(candidate) {
  return candidate && typeof candidate === 'object' ? (ONTOLOGY_FINGERPRINTS.get(candidate) ?? null) : null
}

/** Compare a recorded ontology evidence fingerprint against a current fingerprint without touching raw text. */
export function compareOntologyEvidenceFingerprint(recorded, current) {
  if (!record(recorded) || typeof recorded.id !== 'string' || typeof recorded.hash !== 'string' || typeof recorded.revision !== 'string') {
    return { status: 'unavailable', matches: false, changed: false, id: null, recordedRevision: null, recordedHash: null, currentRevision: null, currentHash: null }
  }
  if (!record(current) || typeof current.hash !== 'string' || typeof current.revision !== 'string') {
    return { status: 'missing_or_unauthorized', matches: false, changed: true, id: recorded.id, recordedRevision: recorded.revision, recordedHash: recorded.hash, currentRevision: null, currentHash: null }
  }
  const matches = current.id === recorded.id && current.hash === recorded.hash && current.revision === recorded.revision
  return {
    status: matches ? 'unchanged' : 'modified',
    matches,
    changed: !matches,
    id: recorded.id,
    recordedRevision: recorded.revision,
    recordedHash: recorded.hash,
    currentRevision: current.revision,
    currentHash: current.hash,
  }
}
