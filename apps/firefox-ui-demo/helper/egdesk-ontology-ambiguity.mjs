// Pre-turn structural ontology ambiguity view (flag EGDESK_AMBIGUITY_HINT, default off; off = nothing here is called).
// Code inspects ONLY the ontology graph structure (multiple occurrences of the same concept, multiple snapshots of the
// same subject, or multiple distinct boundaries for the same term_sense). It never applies keyword rules and never decides
// whether the person's message is ambiguous: it only reports the structural candidates so the answering model can judge.

import { isProhibitedRecord } from './egdesk-ontology-agent-scope.mjs'

export const AMBIGUITY_HINT_RULE = [
  'Ontology ambiguity note (structural candidates only; judge from the person’s message):',
  'The ontology targets below each have multiple distinct snapshot, occurrence, or sense candidates.',
  'If the person’s message does NOT explicitly identify which concrete candidate or machine they mean, do NOT assume or assert one (never treat a planned snapshot as the current machine).',
  'Instead, answer conditionally across the relevant candidates or ask one brief clarifying question to confirm which candidate they mean.',
  'If the person’s message explicitly identifies one specific candidate, answer for that candidate normally.',
].join('\n')

export const AMBIGUITY_HINT_LIMITS = Object.freeze({
  maxEntries: 6,
  maxCandidates: 6,
  maxSharedParts: 8,
  maxDistinctive: 6,
  maxChars: 1800,
})

const ONTOLOGY_SLICES = Object.freeze({ past: 'past', present: 'present', future: 'planned', planned: 'planned', hypothetical: 'hypothetical' })
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const oneLine = (value, max) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  if (text.length <= max) return text
  let end = Math.max(1, max - 1)
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return `${text.slice(0, end)}…`
}
const normTerm = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

function buildOccurrencePath(occ, occByRef, nodeLabel) {
  const parts = []
  const seen = new Set()
  let cur = occ
  while (cur && !seen.has(cur.refId)) {
    seen.add(cur.refId)
    const label = oneLine(cur.label || nodeLabel.get(cur.conceptId) || cur.conceptId, 60)
    if (label) parts.unshift(label)
    cur = typeof cur.parentRef === 'string' ? occByRef.get(cur.parentRef) : null
  }
  return parts.join(' > ')
}

/**
 * ontologyAmbiguityView(graph) → { byCandidateId: Map<string, AmbiguityEntry> }
 * Purely structural:
 *   1. Concept nodes whose conceptId appears in >= 2 distinct occurrences (e.g. RAM shared across present/planned snapshots).
 *   2. Snapshots and snapshot document nodes whose subjectId has >= 2 snapshots (e.g. company-server@present and @future).
 *   3. Active term_sense nodes whose normalized term has >= 2 distinct boundaries.
 * Never throws.
 */
export function ontologyAmbiguityView(graph) {
  const byCandidateId = new Map()
  if (!record(graph)) return { byCandidateId }

  const blockedIds = new Set()
  for (const list of [graph.prohibitions, graph.tombstones, graph.doNotRemember, graph.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const r of list) {
      const id = typeof r === 'string' ? r.trim() : (record(r) ? (r.factId ?? r.nodeId ?? r.targetId ?? r.snapshotId ?? r.refId ?? r.id) : null)
      if (typeof id === 'string' && id.trim()) blockedIds.add(id.trim())
    }
  }
  for (const node of Array.isArray(graph.nodes) ? graph.nodes : []) {
    if (record(node) && isProhibitedRecord(node) && typeof node.id === 'string' && node.id.trim()) blockedIds.add(node.id.trim())
  }
  for (const snap of Array.isArray(graph.snapshots) ? graph.snapshots : []) {
    if (!record(snap) || !isProhibitedRecord(snap)) continue
    for (const k of [snap.snapshotId, snap.id, snap.rootRef]) if (typeof k === 'string' && k.trim()) blockedIds.add(k.trim())
  }
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter(node => record(node) && typeof node.id === 'string' && !isProhibitedRecord(node) && !blockedIds.has(node.id) && !blockedIds.has(node.subjectId) && !blockedIds.has(node.about))
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const nodeLabel = new Map(nodes.map(node => [node.id, oneLine(node.label || node.id, 80)]))

  const snapshots = (Array.isArray(graph.snapshots) ? graph.snapshots : []).filter(
    s => record(s) && typeof s.snapshotId === 'string' && typeof s.subjectId === 'string' && !isProhibitedRecord(s) && !blockedIds.has(s.snapshotId) && !blockedIds.has(s.id) && !blockedIds.has(s.subjectId),
  )
  const snapshotById = new Map(snapshots.map(s => [s.snapshotId, s]))

  // Collect occurrences from top-level graph.occurrences, falling back to snapshot.occurrences if flat list is empty.
  const rawOccurrences = Array.isArray(graph.occurrences) && graph.occurrences.length
    ? graph.occurrences
    : snapshots.flatMap(s => (Array.isArray(s.occurrences) ? s.occurrences.map(o => ({ ...o, snapshotId: s.snapshotId, subjectId: s.subjectId, timeSlice: s.timeSlice, status: s.status })) : []))
  const occurrences = rawOccurrences.filter(o => record(o) && !isProhibitedRecord(o) && typeof o.refId === 'string' && typeof o.conceptId === 'string' && typeof o.snapshotId === 'string' && snapshotById.has(o.snapshotId) && !blockedIds.has(o.refId) && !blockedIds.has(o.conceptId) && !blockedIds.has(o.subjectId))
  const occByRef = new Map(occurrences.map(o => [o.refId, o]))

  // Group snapshots by subjectId and compute per-snapshot distinctive concepts and shared concepts.
  const snapshotsBySubject = new Map()
  for (const s of snapshots) {
    if (!snapshotsBySubject.has(s.subjectId)) snapshotsBySubject.set(s.subjectId, [])
    snapshotsBySubject.get(s.subjectId).push(s)
  }

  const occsBySnapshot = new Map()
  for (const o of occurrences) {
    if (!occsBySnapshot.has(o.snapshotId)) occsBySnapshot.set(o.snapshotId, [])
    occsBySnapshot.get(o.snapshotId).push(o)
  }

  const distinctiveBySnapshot = new Map()
  for (const [subjectId, list] of snapshotsBySubject) {
    if (list.length < 2) continue
    const conceptSnapshots = new Map()
    const conceptFirstLabel = new Map()
    for (const s of list) {
      const seenInSnap = new Set()
      for (const o of occsBySnapshot.get(s.snapshotId) ?? []) {
        if (!conceptFirstLabel.has(o.conceptId)) {
          const lbl = oneLine(o.label || nodeLabel.get(o.conceptId) || o.conceptId, 60)
          if (lbl) conceptFirstLabel.set(o.conceptId, lbl)
        }
        if (seenInSnap.has(o.conceptId)) continue
        seenInSnap.add(o.conceptId)
        conceptSnapshots.set(o.conceptId, (conceptSnapshots.get(o.conceptId) ?? 0) + 1)
      }
    }
    const sharedParts = []
    for (const [conceptId, count] of conceptSnapshots) {
      if (count >= 2) {
        const lbl = conceptFirstLabel.get(conceptId)
        if (lbl && !sharedParts.includes(lbl)) sharedParts.push(lbl)
      }
    }
    for (const s of list) {
      const distinctive = []
      for (const o of occsBySnapshot.get(s.snapshotId) ?? []) {
        if (conceptSnapshots.get(o.conceptId) === 1) {
          const lbl = oneLine(o.label || nodeLabel.get(o.conceptId) || o.conceptId, 60)
          if (lbl && !distinctive.includes(lbl)) distinctive.push(lbl)
        }
      }
      distinctiveBySnapshot.set(s.snapshotId, distinctive.slice(0, AMBIGUITY_HINT_LIMITS.maxDistinctive))
    }

    const rootOcc = (occsBySnapshot.get(list[0].snapshotId) ?? []).find(o => o.parentRef == null)
    const subjectLabel = oneLine(rootOcc?.label || nodeLabel.get(rootOcc?.conceptId) || nodeLabel.get(subjectId) || subjectId, 80)
    const entry = {
      key: `subject:${subjectId}`,
      kind: 'subject_snapshots',
      subjectId,
      label: subjectLabel,
      sharedParts: sharedParts.slice(0, AMBIGUITY_HINT_LIMITS.maxSharedParts),
      candidates: list.slice(0, AMBIGUITY_HINT_LIMITS.maxCandidates).map(s => ({
        snapshotId: s.snapshotId,
        snapshotLabel: oneLine(s.label || s.snapshotId, 80),
        timeSlice: typeof s.timeSlice === 'string' && Object.prototype.hasOwnProperty.call(ONTOLOGY_SLICES, s.timeSlice) ? ONTOLOGY_SLICES[s.timeSlice] : 'unknown',
        status: typeof s.status === 'string' && s.status.trim() ? oneLine(s.status, 40) : null,
        distinctive: distinctiveBySnapshot.get(s.snapshotId) ?? [],
      })),
    }
    for (const s of list) {
      byCandidateId.set(`ontology-snapshot:${s.snapshotId}`, entry)
      if (typeof s.id === 'string' && nodeById.has(s.id)) byCandidateId.set(`ontology:${s.id}`, entry)
    }
  }

  // Group occurrences by conceptId: any concept appearing in >= 2 occurrences has multiple structural candidates.
  const occsByConcept = new Map()
  for (const o of occurrences) {
    if (!occsByConcept.has(o.conceptId)) occsByConcept.set(o.conceptId, [])
    occsByConcept.get(o.conceptId).push(o)
  }
  for (const [conceptId, list] of occsByConcept) {
    if (list.length < 2 || !nodeById.has(conceptId)) continue
    const label = oneLine(nodeLabel.get(conceptId) || list[0].label || conceptId, 80)
    const entry = {
      key: `concept:${conceptId}`,
      kind: 'shared_concept',
      conceptId,
      label,
      candidates: list.slice(0, AMBIGUITY_HINT_LIMITS.maxCandidates).map(o => {
        const s = snapshotById.get(o.snapshotId)
        const pathText = buildOccurrencePath(o, occByRef, nodeLabel)
        const distinctive = o.parentRef == null ? (distinctiveBySnapshot.get(o.snapshotId) ?? []) : []
        return {
          refId: o.refId,
          snapshotId: o.snapshotId,
          snapshotLabel: oneLine(s?.label || o.snapshotId, 80),
          timeSlice: typeof s?.timeSlice === 'string' && Object.prototype.hasOwnProperty.call(ONTOLOGY_SLICES, s.timeSlice) ? ONTOLOGY_SLICES[s.timeSlice] : 'unknown',
          status: typeof s?.status === 'string' && s.status.trim() ? oneLine(s.status, 40) : null,
          path: pathText,
          ...(distinctive.length ? { distinctive } : {}),
        }
      }),
    }
    byCandidateId.set(`ontology:${conceptId}`, entry)
  }

  // Group active term_sense / Dream ConceptSense nodes by normalized term: >= 2 distinct boundaries is a structural sense ambiguity.
  const sensesByTerm = new Map()
  for (const node of nodes) {
    if ((node.type !== 'term_sense' && node.type !== 'ConceptSense') || node.supersededBy || typeof node.term !== 'string' || typeof node.boundary !== 'string') continue
    const k = normTerm(node.term)
    if (!k) continue
    if (!sensesByTerm.has(k)) sensesByTerm.set(k, [])
    sensesByTerm.get(k).push(node)
  }
  for (const [k, list] of sensesByTerm) {
    const boundaries = new Set(list.map(n => normTerm(n.boundary)).filter(Boolean))
    if (boundaries.size < 2) continue
    const entry = {
      key: `term:${k}`,
      kind: 'term_senses',
      term: oneLine(list[0].term, 80),
      label: oneLine(list[0].term, 80),
      candidates: list.slice(0, AMBIGUITY_HINT_LIMITS.maxCandidates).map(n => ({
        nodeId: n.id,
        boundary: oneLine(n.boundary, 80),
        definition: oneLine(n.definition || n.summary || n.body, 120),
      })),
    }
    for (const n of list) byCandidateId.set(`ontology:${n.id}`, entry)
  }

  return { byCandidateId }
}

/** Validate a normalized ambiguity descriptor before carrying it on a candidate. */
export function isAmbiguityEntry(value) {
  return record(value) && typeof value.key === 'string' && value.key.length > 0 && Array.isArray(value.candidates) && value.candidates.length >= 2
}

/** Format deduplicated structural ambiguity entries into one bounded preamble block, or '' when none apply. */
export function formatAmbiguityHint(entries) {
  if (!Array.isArray(entries) || !entries.length) return ''
  const unique = []
  const seen = new Set()
  for (const entry of entries) {
    if (!isAmbiguityEntry(entry) || seen.has(entry.key)) continue
    seen.add(entry.key)
    unique.push(entry)
    if (unique.length >= AMBIGUITY_HINT_LIMITS.maxEntries) break
  }
  if (!unique.length) return ''

  const lines = [AMBIGUITY_HINT_RULE]
  let size = AMBIGUITY_HINT_RULE.length
  for (const entry of unique) {
    const block = []
    if (entry.kind === 'shared_concept') {
      block.push(`- ${entry.label} (concept "${entry.conceptId}", ${entry.candidates.length} occurrences):`)
      for (const c of entry.candidates) {
        const tag = `time=${c.timeSlice}${c.status ? ` status=${c.status}` : ''}${c.distinctive?.length ? `; distinctive: ${c.distinctive.join(', ')}` : ''}`
        block.push(`  * ${c.snapshotLabel} [${tag}]: ${c.path}`)
      }
    } else if (entry.kind === 'subject_snapshots') {
      const shared = entry.sharedParts?.length ? `; shared parts: ${entry.sharedParts.join(', ')}` : ''
      block.push(`- ${entry.label} (subject "${entry.subjectId}", ${entry.candidates.length} snapshots${shared}):`)
      for (const c of entry.candidates) {
        const tag = `time=${c.timeSlice}${c.status ? ` status=${c.status}` : ''}${c.distinctive?.length ? `; distinctive: ${c.distinctive.join(', ')}` : ''}`
        block.push(`  * ${c.snapshotLabel} [${tag}]`)
      }
    } else if (entry.kind === 'term_senses') {
      block.push(`- ${entry.label} (${entry.candidates.length} term senses):`)
      for (const c of entry.candidates) {
        block.push(`  * [${c.boundary}]${c.definition ? `: ${c.definition}` : ''}`)
      }
    }
    const text = block.join('\n')
    if (lines.length > 1 && size + text.length + 1 > AMBIGUITY_HINT_LIMITS.maxChars) break
    lines.push(text)
    size += text.length + 1
  }
  return lines.length > 1 ? lines.join('\n') : ''
}
