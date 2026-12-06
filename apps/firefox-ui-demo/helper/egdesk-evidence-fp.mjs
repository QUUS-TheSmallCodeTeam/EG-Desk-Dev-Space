import { createHash } from 'node:crypto'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'

// Provisional (default off; owner approval required before any UI/product naming).
// Records only identifier, version fingerprint (revision/hash), source identifier and allowed scope
// for selected ontology items. Never copies raw body, summary or title text.
export const ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG = 'EGDESK_ONTOLOGY_EVIDENCE_FINGERPRINT'
export const ontologyEvidenceFingerprintOn = (env = process.env) => env?.[ONTOLOGY_EVIDENCE_FINGERPRINT_FLAG] === 'on'

const ONTOLOGY_FINGERPRINTS = new WeakMap()
const text = value => (typeof value === 'string' ? value.trim() : '')
const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sha256Hex = value => createHash('sha256').update(value).digest('hex')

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
  const loadedBody = typeof candidate.loadText === 'function' ? candidate.loadText() : null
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

/** Attach non-forged fingerprint metadata to collected ontology candidates in a module-private WeakMap. */
export function attachOntologyEvidenceFingerprints(rawGraph, candidates, agentScope = null) {
  if (!Array.isArray(candidates) || !record(rawGraph)) return candidates
  const agentId = typeof agentScope?.agentProfileId === 'string' && agentScope.agentProfileId ? agentScope.agentProfileId : null
  for (const candidate of candidates) {
    const fp = fingerprintForCandidate(rawGraph, candidate, agentId)
    if (fp) ONTOLOGY_FINGERPRINTS.set(candidate, Object.freeze({ ...fp, scope: Object.freeze({ ...fp.scope }) }))
  }
  return candidates
}

/**
 * Compute identifier, version fingerprint (revision/hash), source identifier and allowed scope
 * for one ontology item in a scoped graph. Returns null when absent, hidden or unauthorized.
 * Never returns raw body, summary or title text.
 */
export function ontologyItemFingerprint(rawGraph, ref, { selfSkip = false, agentScope = null, snapshotParts = false, conflictRead = false } = {}) {
  if (!record(rawGraph) || typeof ref !== 'string' || !(ref.startsWith('ontology:') || ref.startsWith('ontology-snapshot:'))) return null
  const agentId = typeof agentScope?.agentProfileId === 'string' && agentScope.agentProfileId ? agentScope.agentProfileId : null
  const list = candidatesFromOntologyGraph(rawGraph, {
    selfSkip: selfSkip === true,
    ...(snapshotParts === true ? { snapshotParts: true } : {}),
    ...(conflictRead === true ? { conflictRead: true } : {}),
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
