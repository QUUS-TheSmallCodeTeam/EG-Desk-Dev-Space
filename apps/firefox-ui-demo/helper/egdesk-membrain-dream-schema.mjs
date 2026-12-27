import { resolveEvidence, literalSpan } from './egdesk-membrain-dream-evidence.mjs'
// Host-only compiler. No model-provided patches, ids for new rows, paths, scope or permissions.
import { createHash } from 'node:crypto'
import { graphForAgent, isProhibitedRecord, nodeVisibleTo } from './egdesk-ontology-agent-scope.mjs'
const digest = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24)
const nfc = (s) => (typeof s === 'string' ? s.normalize('NFC') : s)
const clipSafe = (s, max) => {
  if (typeof s !== 'string' || s.length <= max) return s
  let end = max
  if (end > 0 && end < s.length) {
    const prev = s.charCodeAt(end - 1)
    const next = s.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return s.slice(0, end)
}
const requireFit = (v, code) => {
  if (!v) throw new Error(code)
}
const text = (v, max = 2000) => {
  requireFit(typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'), 'invalid_text')
  return v.trim()
}
// Flag EGDESK_MEMBRAIN_FACT_SPLIT (default off): structural bounds only on model-normalized displayFact; never strips words.
const DISPLAY_FACT_CTRL_RE = /[\x00-\x1f\x7f\u2028\u2029]/
function validateDisplayFact(v) {
  if (typeof v !== 'string' || DISPLAY_FACT_CTRL_RE.test(v)) return null
  const clean = v.trim()
  if (!clean || clean.length > 300 || clean.includes('```')) return null
  if ((clean.startsWith('{') && clean.endsWith('}')) || (clean.startsWith('[') && clean.endsWith(']'))) return null
  return clean
}
const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
// Fresh person text, not a guessed snapshot, prior fact, assistant answer or stale turn, must identify the owner.
const localNames = Object.assign(Object.create(null), { macbook: ['맥북'], 'server-rack': ['랙 서버', 'rack server', 'server rack'] })
const localNamesOf = id => (typeof id === 'string' && Object.hasOwn(localNames, id) ? localNames[id] : [])
function ownerNames(graph, snapshots, snapshot, part) {
  const others = snapshots.filter(
    (s) => s.snapshotId !== snapshot.snapshotId && s.occurrences.some((o) => o.conceptId === part.conceptId),
  )
  if (!others.length) return null
  const names = []
  const visited = new Set()
  let cur = part
  while (cur && !visited.has(cur.refId)) {
    visited.add(cur.refId)
    if (!others.some((s) => s.occurrences.some((o) => o.conceptId === cur.conceptId))) {
      const n = graph.nodes.find((n) => n.id === cur.conceptId)
      names.push(cur.label, n?.label, ...(n?.aliases ?? []), ...localNamesOf(cur.conceptId))
    }
    cur = snapshot.occurrences.find((o) => o.refId === cur.parentRef)
  }
  return names.filter(Boolean).map(norm)
}
const unchanged = /그대로|변경하지 않|바꾸지 않|unchanged|unchanged from/i
const doneToday = (s) => {
  const clean = nfc(String(s ?? ''))
  return (
    /오늘|today/i.test(clean) &&
    /늘린|늘렸|올렸|교체했|설치했|upgraded|increased|installed|replaced/i.test(clean) &&
    !/[?？]|예정|계획|할까|않았|did not|if /i.test(clean)
  )
}
const DREAM_CANDIDATE_MAX = 64
const DREAM_CANDIDATE_TITLE_MAX = 80
const DREAM_CANDIDATE_ITEM_MAX = 40
const DREAM_CANDIDATE_PARTS_MAX = 12
const DREAM_CANDIDATE_ALIASES_MAX = 6
const DREAM_CHILD_TYPES = new Set([
  'fact',
  'plan_progress',
  'person_state',
  'present_intent',
  'future_option',
  'world_correction',
  'goal',
  'working_rule',
  'open_question',
  'hypothesis',
  'schedule',
  'event',
  'source_statement',
  'agent_note',
])
const shortText = (v, max = DREAM_CANDIDATE_TITLE_MAX) => {
  if (typeof v !== 'string') return ''
  const clean = v.replace(/\s+/g, ' ').trim()
  return clipSafe(clean, max)
}
const isSelfDescriptionNode = (n) =>
  n?.synthetic === true ||
  n?.layer === 'ontology' ||
  n?.layer === 'projection' ||
  (typeof n?.layer === 'string' && n.layer.length > 0 && n.type === n.layer)

// Host-only permission-filtered candidate catalog (short titles and structure only; never bodies, fact values, or other Agents' private records).
export function dreamCandidates(graph, profile, { maxCandidates = DREAM_CANDIDATE_MAX } = {}) {
  const safeGraph = graph && typeof graph === 'object' ? graphForAgent(graph, profile ?? null) : null
  const rawNodes = Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []
  const nodes = rawNodes.filter((n) => n && typeof n.id === 'string' && n.id.trim() && !isProhibitedRecord(n) && nodeVisibleTo(n, profile))
  const visibleById = new Map(nodes.map((n) => [n.id, n]))
  const rawSnapshots = Array.isArray(safeGraph?.snapshots) ? safeGraph.snapshots : []
  const visibleSnapshots = rawSnapshots.filter((s) => s && typeof s.id === 'string' && !isProhibitedRecord(s) && visibleById.has(s.id))
  const rawEdges = Array.isArray(safeGraph?.edges) ? safeGraph.edges : []
  const limit = Number.isInteger(maxCandidates) && maxCandidates > 0 ? Math.min(maxCandidates, 400) : DREAM_CANDIDATE_MAX
  const out = []
  const coveredNodeIds = new Set()
  const coveredSubjectIds = new Set()
  const snapsBySubject = new Map()
  for (const s of visibleSnapshots) {
    if (!snapsBySubject.has(s.subjectId)) snapsBySubject.set(s.subjectId, [])
    snapsBySubject.get(s.subjectId).push(s)
  }
  for (const [subjectId, snaps] of snapsBySubject) {
    if (out.length >= limit) break
    const primary = snaps.find((s) => s.timeSlice === 'present') ?? snaps[0]
    const rootOcc = primary.occurrences?.find((o) => o.refId === primary.rootRef)
    const rootNode = rootOcc ? visibleById.get(rootOcc.conceptId) : null
    const docNode = visibleById.get(primary.id)
    const title = shortText(rootOcc?.label || rootNode?.label || docNode?.label || subjectId)
    if (!title) continue
    const aliases = []
    for (const a of rootNode?.aliases ?? []) {
      const clean = shortText(a, DREAM_CANDIDATE_ITEM_MAX)
      if (clean && clean !== title && !aliases.includes(clean)) aliases.push(clean)
      if (aliases.length >= DREAM_CANDIDATE_ALIASES_MAX) break
    }
    const slices = []
    const parts = []
    for (const s of snaps) {
      coveredNodeIds.add(s.id)
      const sliceTag = shortText([s.timeSlice, s.status].filter(Boolean).join('/'), DREAM_CANDIDATE_ITEM_MAX)
      if (sliceTag && !slices.includes(sliceTag)) slices.push(sliceTag)
      for (const o of s.occurrences ?? []) {
        if (typeof o?.conceptId === 'string') coveredNodeIds.add(o.conceptId)
        if (o?.refId === s.rootRef) continue
        const partLabel = shortText(o?.label || visibleById.get(o?.conceptId)?.label || '', DREAM_CANDIDATE_ITEM_MAX)
        if (partLabel && partLabel !== title && !parts.includes(partLabel) && parts.length < DREAM_CANDIDATE_PARTS_MAX)
          parts.push(partLabel)
      }
    }
    coveredSubjectIds.add(subjectId)
    out.push({
      id: primary.id,
      kind: 'subject',
      title,
      ...(aliases.length ? { aliases } : {}),
      ...(slices.length ? { slices } : {}),
      ...(parts.length ? { parts } : {}),
    })
  }
  const worldPartsBySubject = new Map()
  const coveredWorldPartIds = new Set()
  for (const e of rawEdges) {
    if (e?.relation !== 'includes-part') continue
    const factNode = visibleById.get(e.source)
    const partNode = visibleById.get(e.target)
    if (!factNode || !partNode || partNode.type !== 'world_part') continue
    const ownerId = typeof factNode.subjectId === 'string' ? factNode.subjectId : factNode.about
    if (!ownerId || !visibleById.has(ownerId)) continue
    if (!worldPartsBySubject.has(ownerId)) worldPartsBySubject.set(ownerId, [])
    const partLabel = shortText(partNode.label, DREAM_CANDIDATE_ITEM_MAX)
    if (partLabel && !worldPartsBySubject.get(ownerId).includes(partLabel)) {
      worldPartsBySubject.get(ownerId).push(partLabel)
    }
    coveredWorldPartIds.add(partNode.id)
  }
  const primaryNodeIds = new Set(out.map((c) => c.id))
  for (const n of nodes) {
    if (out.length >= limit) break
    if (coveredNodeIds.has(n.id) || coveredWorldPartIds.has(n.id) || isSelfDescriptionNode(n) || n.type === 'place')
      continue
    if (DREAM_CHILD_TYPES.has(n.type)) continue
    if (n.type === 'ConceptSense') {
      const title = shortText(n.term || n.label)
      if (!title) continue
      const boundary = shortText(n.boundary, 60)
      out.push({ id: n.id, kind: 'term_sense', title, ...(boundary ? { boundary } : {}) })
      primaryNodeIds.add(n.id)
      continue
    }
    if (n.type === 'DocumentCarrier' || n.type === 'document_claim') {
      const title = shortText(n.carrier || n.label)
      if (!title) continue
      const locator = shortText(n.locator, 60)
      out.push({ id: n.id, kind: 'document', title, ...(locator ? { locator } : {}) })
      primaryNodeIds.add(n.id)
      continue
    }
    const title = shortText(n.label || n.topic || '')
    if (!title) continue
    const aliases = []
    for (const a of n.aliases ?? []) {
      const clean = shortText(a, DREAM_CANDIDATE_ITEM_MAX)
      if (clean && clean !== title && !aliases.includes(clean)) aliases.push(clean)
      if (aliases.length >= DREAM_CANDIDATE_ALIASES_MAX) break
    }
    const parts = (worldPartsBySubject.get(n.id) ?? []).slice(0, DREAM_CANDIDATE_PARTS_MAX)
    out.push({
      id: n.id,
      kind: shortText(n.type || 'concept', DREAM_CANDIDATE_ITEM_MAX) || 'concept',
      title,
      ...(aliases.length ? { aliases } : {}),
      ...(parts.length ? { parts } : {}),
    })
    primaryNodeIds.add(n.id)
  }
  for (const n of nodes) {
    if (out.length >= limit) break
    if (coveredNodeIds.has(n.id) || isSelfDescriptionNode(n) || !DREAM_CHILD_TYPES.has(n.type)) continue
    if (
      (typeof n.subjectId === 'string' && (coveredSubjectIds.has(n.subjectId) || primaryNodeIds.has(n.subjectId))) ||
      (typeof n.about === 'string' && (coveredSubjectIds.has(n.about) || primaryNodeIds.has(n.about) || coveredNodeIds.has(n.about)))
    )
      continue
    const title = shortText(n.topic || n.label || '')
    if (!title) continue
    out.push({ id: n.id, kind: shortText(n.type, DREAM_CANDIDATE_ITEM_MAX) || 'record', title })
  }
  return out
}

export function dreamGraphDigest(graph, profile) {
  const safeGraph = graph && typeof graph === 'object' ? graphForAgent(graph, profile ?? null) : null
  const nodes = (Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).filter(
    (n) => n && typeof n.id === 'string' && !isProhibitedRecord(n) && nodeVisibleTo(n, profile),
  )
  const visibleIds = new Set(nodes.map((n) => n.id))
  const snapshots = (Array.isArray(safeGraph?.snapshots) ? safeGraph.snapshots : []).filter(
    (s) => s && typeof s.id === 'string' && !isProhibitedRecord(s) && visibleIds.has(s.id),
  )
  const edges = (Array.isArray(safeGraph?.edges) ? safeGraph.edges : []).filter(
    (e) => e && !isProhibitedRecord(e) && visibleIds.has(e.source) && visibleIds.has(e.target),
  )
  return createHash('sha256').update(JSON.stringify({ nodes, snapshots, edges })).digest('hex')
}

export function dreamSlice(graph, window, profile, { factSplit = false, selectedIds = null } = {}) {
  const safeGraph = graph && typeof graph === 'object' ? graphForAgent(graph, profile ?? null) : { nodes: [], snapshots: [], edges: [] }
  const nodes = (Array.isArray(safeGraph.nodes) ? safeGraph.nodes : []).filter((n) => !isProhibitedRecord(n) && nodeVisibleTo(n, profile)),
    words = norm(window.map((t) => t.text + ' ' + (t.answer ?? '')).join(' '))
  const visibleIds = new Set(nodes.map((n) => n.id))
  const safeSnapshots = Array.isArray(safeGraph.snapshots) ? safeGraph.snapshots : []
  const ids = new Set(
    nodes
      .filter((n) =>
        [n.label, ...(n.aliases ?? [])].some(
          (l) =>
            typeof l === 'string' &&
            l &&
            (words.includes(norm(l)) || l.split(/\s+/).some((word) => word.length >= 2 && words.includes(norm(word)))),
        ),
      )
      .map((n) => n.id),
  )
  const hasSelected = selectedIds != null
  if (hasSelected) {
    const visibleSnaps = safeSnapshots.filter((s) => visibleIds.has(s.id))
    const snapBySnapId = new Map(visibleSnaps.map((s) => [s.snapshotId, s]))
    const snapsBySubject = new Map()
    for (const s of visibleSnaps) {
      if (!snapsBySubject.has(s.subjectId)) snapsBySubject.set(s.subjectId, [])
      snapsBySubject.get(s.subjectId).push(s)
    }
    for (const rawId of selectedIds) {
      if (typeof rawId !== 'string' || !rawId) continue
      if (visibleIds.has(rawId)) ids.add(rawId)
      else if (snapBySnapId.has(rawId)) ids.add(snapBySnapId.get(rawId).id)
      else if (snapsBySubject.has(rawId)) {
        for (const s of snapsBySubject.get(rawId)) ids.add(s.id)
      }
    }
  }
  const snapshots = safeSnapshots.filter(
    (s) =>
      visibleIds.has(s.id) &&
      (ids.has(s.id) ||
        s.occurrences.some((o) => ids.has(o.conceptId) || words.includes(norm(o.label || o.conceptId)))),
  )
  const subjects = new Set(snapshots.map((s) => s.subjectId))
  const all = safeSnapshots.filter((s) => subjects.has(s.subjectId) && visibleIds.has(s.id))
  for (const s of all) {
    ids.add(s.id)
    for (const o of s.occurrences) ids.add(o.conceptId)
  }
  for (const n of nodes)
    if (
      subjects.has(n.subjectId) ||
      ids.has(n.about) ||
      (hasSelected && typeof n.subjectId === 'string' && ids.has(n.subjectId)) ||
      [n.term, n.boundary, n.carrier, n.concept].some((l) => typeof l === 'string' && l && words.includes(norm(l)))
    )
      ids.add(n.id)
  if (hasSelected && Array.isArray(safeGraph.edges)) {
    let added = false
    for (const e of safeGraph.edges) {
      if (
        ['includes-part', 'states', 'in-boundary'].includes(e?.relation) &&
        ids.has(e.source) &&
        visibleIds.has(e.target) &&
        !ids.has(e.target)
      ) {
        ids.add(e.target)
        added = true
      }
    }
    if (added) {
      for (const n of nodes) {
        if (ids.has(n.about) || (typeof n.subjectId === 'string' && ids.has(n.subjectId))) ids.add(n.id)
      }
    }
  }
  return {
    snapshots: all.map(({ snapshotId, subjectId, timeSlice, status, rootRef, occurrences }) => ({
      snapshotId,
      subjectId,
      timeSlice,
      status,
      rootRef,
      occurrences: occurrences.map(({ refId, conceptId, parentRef, label }) => ({
        refId,
        conceptId,
        parentRef,
        label,
      })),
    })),
    nodes: nodes
      .filter((n) => ids.has(n.id))
      .map(
        ({
          id,
          label,
          type,
          subjectId,
          snapshotId,
          occurrenceId,
          attribute,
          value,
          displayFact,
          timeSlice,
          time,
          term,
          boundary,
          carrier,
          locator,
          claim,
          concept,
          definition,
          topic,
          statement,
          source,
          mode,
          facet,
          statedTimeSlice,
          referencedTimeSlice,
          recurrence,
          supersededBy,
        }) => ({
          id,
          label,
          type,
          subjectId,
          snapshotId,
          occurrenceId,
          attribute,
          value,
          ...(factSplit === true && displayFact !== undefined ? { displayFact } : {}),
          timeSlice,
          time,
          term,
          boundary,
          carrier,
          locator,
          claim,
          concept,
          definition,
          topic,
          statement,
          source,
          mode,
          facet,
          statedTimeSlice,
          referencedTimeSlice,
          recurrence,
          supersededBy,
        }),
      ),
  }
}
// Resolve the writer's discourse boundaries once for the whole proposal batch, before applying any op.
export function dreamReportedScopes(rows, turns, operations = []) {
  requireFit(Array.isArray(rows) && rows.length <= 48, 'invalid_reported_scopes')
  const scopes = rows.map((row) => {
    const t = turns.find((t) => t.id === row?.turnId),
      span = resolveEvidence(t, row),
      source = text(row.source, 160)
    requireFit(
      turns.some((turn) => literalSpan(turn.text, source)),
      'unquoted_source',
    )
    return { ...span, source }
  })
  // Also fence the literal core of each independently proposed relay, even if the writer forgot its enclosing block.
  for (const op of operations) {
    if (
      op?.kind !== 'source_statement' ||
      op.claimBasis !== 'explicit_attribution' ||
      typeof op.statement !== 'string' ||
      !op.statement ||
      typeof op.source !== 'string' ||
      !op.source ||
      !Array.isArray(op.evidence)
    )
      continue
    for (const e of op.evidence.slice(0, 12)) {
      const t = turns.find((t) => t.id === e?.turnId)
      let span
      try {
        span = resolveEvidence(t, e)
      } catch {
        continue
      }
      const hit = literalSpan(span.quote, op.statement)
      if (!hit || !turns.some((t) => literalSpan(t.text, op.source))) continue
      const start = span.start + hit.start,
        end = span.start + hit.end
      if (!scopes.some((s) => s.turnId === t.id && s.source === op.source && s.start <= start && s.end >= end))
        scopes.push({ turnId: t.id, start, end, source: op.source })
    }
  }
  return scopes
}
// Marks of the person only: an imported seed fact, a DREAM record or an automatic one without them stays replaceable, as before.
// The change log keeps its last 200 rows. A fact whose own row has left it may have been the person's, so it stays too.
const markedByPerson = (graph, node) => {
  if (node.humanDecision === true || node.protectedByHuman === true || ['person', 'human', 'user'].includes(String(node.decisionOwner ?? '').trim().toLowerCase())) return true
  const rows = (graph.membrainLog ?? []).filter((row) => !row.revertedAt && row.added?.some((item) => item.collection === 'nodes' && item.key === node.id))
  if (!rows.length) return String(node.path ?? '').startsWith('ontology/facts/')
  return rows.some(
    ({ kind, provenance }) =>
      provenance?.confirmedByPerson === true ||
      ['person_record', 'person_edit', 'conflict_resolve'].includes(kind) ||
      (Boolean(provenance?.confirmationId) && provenance.auto !== true && !String(kind).startsWith('dream_')),
  )
}
export function compileDream({
  graph,
  op,
  turns,
  freshIds,
  conversationId,
  profile = null,
  allowed,
  at,
  reportedScopes = [],
  factSplit = false,
  protectPerson = false, // flag EGDESK_MEMORY_UPKEEP: what the person decided, wrote or confirmed is never replaced from here
}) {
  requireFit(
    op && typeof op === 'object' && Array.isArray(op.evidence) && op.evidence.length > 0 && op.evidence.length <= 12,
    'missing_evidence',
  )
  const evidence = op.evidence.map((e) => {
    const t = turns.find((t) => t.id === e?.turnId)
    const span = resolveEvidence(t, e)
    requireFit(['statement', 'question', 'request', 'hypothesis'].includes(e.mood), 'invalid_evidence_mood')
    return { ...span, mood: e.mood }
  })
  requireFit(
    evidence.some((e) => freshIds.includes(e.turnId)),
    'old_evidence',
  )
  const literal = (value, fresh = false) =>
    evidence
      .filter((e) => !fresh || freshIds.includes(e.turnId))
      .map((e) => literalSpan(e.quote, value))
      .find(Boolean)?.quote
  // A statement may span two adjacent quoted sentences. Never bridge omitted words, turns, or a non-statement mood.
  const contiguousStatement = (value) => {
    for (const t of turns.filter((t) => freshIds.includes(t.id))) {
      let start, end
      for (const e of evidence
        .filter((e) => e.turnId === t.id && e.mood === 'statement')
        .sort((a, b) => a.start - b.start)) {
        if (end === undefined || (e.start > end && /\S/u.test(t.text.slice(end, e.start)))) {
          start = e.start
          end = e.end
        } else end = Math.max(end, e.end)
        const hit = literalSpan(t.text.slice(start, end), value)
        if (hit) return hit.quote
      }
    }
  }
  const anchor = (value) => {
    const hit = literal(value)
    if (hit) return hit
    for (const t of turns.filter((t) => evidence.some((e) => e.turnId === t.id))) {
      const a = literalSpan(t.text, value)
      if (a) {
        evidence.push({ turnId: t.id, ...a })
        return a.quote
      }
    }
    return null
  }
  const quotes = evidence.map((e) => e.quote).join('\n')
  // A question about a possible procedure does not assert or endorse that hypothesis.
  const freshClaims = evidence.filter(
    (e) => freshIds.includes(e.turnId) && typeof op.statement === 'string' && literalSpan(e.quote, op.statement),
  )
  const kind =
      op.kind === 'hypothesis' && freshClaims.length && freshClaims.every((e) => e.mood === 'question')
        ? 'open_question'
        : op.kind,
    allowedKinds = [
      'person_state',
      'present_intent',
      'future_option',
      'world_correction',
      'goal',
      'working_rule',
      'open_question',
      'hypothesis',
      'composition_match',
      'fact',
      'value_change',
      'correction',
      'new_thing',
      'source_statement',
      'world_observation',
      'plan_progress',
      'schedule',
      'event',
      'document_claim',
      'term_sense',
      'question',
      'hold',
    ]
  requireFit(allowedKinds.includes(kind), 'unknown_operation')
  if (['fact', 'value_change', 'correction', 'world_observation', 'plan_progress', 'composition_match'].includes(kind))
    requireFit(
      evidence.every((e) => e.mood === 'statement'),
      'not_statement_evidence',
    )
  // A later turn may cite the old relay. A new writer cannot turn the persisted source block into direct evidence.
  const previousScopes = (graph.membrainLog ?? [])
    .filter(
      (r) =>
        !r.revertedAt &&
        r.kind === 'dream_source_statement' &&
        r.provenance?.conversationId === conversationId &&
        (r.provenance.agentProfileId ?? null) === profile,
    )
    .flatMap((r) => r.provenance.reportedScopes ?? [])
  if (!['hold', 'question'].includes(kind)) {
    for (const e of evidence)
      for (const scope of [...reportedScopes, ...previousScopes]) {
        if (scope.turnId !== e.turnId || scope.start >= e.end || e.start >= scope.end) continue
        requireFit(kind === 'source_statement' && nfc(op.source) === nfc(scope.source), 'reported_scope_only')
      }
  }
  const key = digest(JSON.stringify([conversationId, profile, op]))
  const id = 'dream-' + key
  const provenance = {
    confirmationId: id,
    ...(kind === 'source_statement' && reportedScopes.length
      ? {
          reportedScopes: reportedScopes
            .filter(
              (scope) =>
                nfc(scope.source) === nfc(op.source) &&
                evidence.some((e) => e.turnId === scope.turnId && e.start < scope.end && e.end > scope.start),
            )
            .map(({ turnId, start, end, source }) => ({ turnId, start, end, source })),
        }
      : {}),
    conversationId,
    answerId:
      turns.find((t) => t.id === evidence.findLast((e) => freshIds.includes(e.turnId)).turnId)?.answerId ?? null,
    evidence,
    turnIds: [...new Set(evidence.map((e) => e.turnId))],
    ...(profile ? { scope: 'agent', agentProfileId: profile } : {}),
  }
  const entry = {
    changeId: 'chg-' + key,
    at,
    kind: 'dream_' + kind,
    provenance,
    subjectId: null,
    snapshotId: null,
    added: [],
    changes: [],
  }
  const fields = {},
    node = (nodeId) => {
      const n = graph.nodes.find((n) => n.id === nodeId && !isProhibitedRecord(n) && nodeVisibleTo(n, profile))
      requireFit(n && allowed.nodes.some((n) => n.id === nodeId), 'unknown_node')
      return n
    }
  const add = (collection, record) => entry.added.push({ collection, key: record.id, record })
  const link = (source, relation, target) =>
    add('edges', {
      id: source + ':' + relation + ':' + target,
      source,
      relation,
      target,
      kind: relation,
      declaredBy: null,
    })
  const make = (nid, type, label, body, extra = {}) =>
    add('nodes', {
      id: nid,
      type,
      label,
      body,
      summary: clipSafe(body, 160),
      layer: 'virtual',
      path: 'ontology/dream/' + nid + '.md',
      ontologyPath: 'dream/' + nid + '.md',
      aliases: [],
      relations: {},
      relationEdges: [],
      occurrences: [],
      referenceEdges: [],
      ...(profile ? { scope: { agentProfileId: profile } } : {}),
      ...extra,
    })
  const supersede = (old) => {
    requireFit(!old.supersededBy && (old.scope?.agentProfileId ?? null) === profile, 'prior_scope_or_stale')
    requireFit(!(protectPerson === true && markedByPerson(graph, old)), 'protected_by_person')
    link(id, 'supersedes', old.id)
    entry.changes.push({
      collection: 'nodes',
      key: old.id,
      before: {},
      absentBefore: ['supersededBy'],
      after: { supersededBy: id },
    })
  }
  if (
    [
      'person_state',
      'present_intent',
      'future_option',
      'world_correction',
      'goal',
      'working_rule',
      'open_question',
      'hypothesis',
    ].includes(kind)
  ) {
    const topic = literal(text(op.topic, 160)),
      value = literal(text(op.statement, 1000), true)
    requireFit(topic && value, 'unquoted_intent')
    const timeSlice = {
      person_state: op.timeSlice === 'past' ? 'past' : 'present',
      present_intent: 'present',
      future_option: 'future',
      world_correction: 'present',
      goal: 'future',
      working_rule: 'future',
      open_question: 'possible',
      hypothesis: 'possible',
    }[kind]
    requireFit(op.layer === 'virtual' && op.timeSlice === timeSlice, 'invalid_intent_time')
    const moods = {
      person_state: op.facet === 'shortlist' || op.facet === 'evaluation' ? ['statement', 'question'] : ['statement'],
      present_intent: ['statement', 'request'],
      future_option: ['statement', 'hypothesis', 'request'],
      world_correction: ['statement'],
      goal: ['request', 'statement', 'question'],
      working_rule: ['statement', 'request'],
      open_question: ['question'],
      hypothesis: ['hypothesis', 'statement'],
    }[kind]
    requireFit(
      evidence.some((e) => freshIds.includes(e.turnId) && moods.includes(e.mood) && literalSpan(e.quote, value)),
      'intent_mood_mismatch',
    )
    const subjectId = 'dream-' + digest(JSON.stringify([profile, conversationId, 'world_subject', nfc(topic)]))
    if (!graph.nodes.some((n) => n.id === subjectId)) make(subjectId, 'world_subject', topic, topic)
    entry.subjectId = subjectId
    const personal = kind === 'person_state'
    if (personal)
      requireFit(['preference', 'association', 'evaluation', 'shortlist'].includes(op.facet), 'invalid_person_facet')
    // A preference ranking can change; distinct assessments of the same subject can remain true together.
    if (personal && op.facet === 'preference' && timeSlice === 'present') {
      const previous = graph.nodes.filter(
        (n) =>
          n.type === kind &&
          n.subjectId === subjectId &&
          n.facet === op.facet &&
          n.timeSlice === 'present' &&
          !n.supersededBy &&
          (n.scope?.agentProfileId ?? null) === profile,
      )
      requireFit(previous.length <= 1, 'ambiguous_person_state')
      if (previous.length) {
        const old = previous[0]
        if (old.value === value) return { aligned: true }
        supersede(old)
        const patch = entry.changes.at(-1)
        patch.before.timeSlice = 'present'
        patch.after.timeSlice = 'past'
      }
    }
    if (kind === 'world_correction' && op.priorId != null) {
      const old = node(op.priorId)
      requireFit(
        old.subjectId === subjectId &&
          ['fact', 'world_correction'].includes(old.type) &&
          old.timeSlice === 'present' &&
          old.value === op.priorValue,
        'prior_mismatch',
      )
      supersede(old)
    }
    make(id, kind, topic, value, {
      topic,
      subjectId,
      about: subjectId,
      value,
      layer: 'virtual',
      timeSlice,
      ...(personal ? { perspective: 'speaker', facet: op.facet } : {}),
      ...(kind === 'future_option' ? { status: 'possible' } : {}),
      ...(kind === 'world_correction' ? { annotation: 'correction' } : {}),
    })
    link(id, 'about', subjectId)
    return { entry }
  }
  if (kind === 'composition_match') {
    const s = allowed.snapshots.find(
      (s) => s.snapshotId === op.snapshotId && s.subjectId === op.subjectId && s.timeSlice === 'present',
    )
    const part = s?.occurrences.find((o) => o.refId === op.occurrenceId),
      root = s?.occurrences.find((o) => o.refId === s.rootRef)
    const named = (o) =>
      o &&
      [o.label, o.conceptId, ...localNamesOf(o.conceptId)].some(
        (name) => name && evidence.some((e) => freshIds.includes(e.turnId) && norm(e.quote).includes(norm(name))),
      )
    requireFit(
      named(root) &&
        named(part) &&
        part !== root &&
        Number.isSafeInteger(op.count) &&
        s.occurrences.filter((o) => o.conceptId === part.conceptId).length === op.count,
      'composition_mismatch',
    )
    return { aligned: true }
  }
  if (kind === 'hold' || kind === 'question') {
    entry.about = text(op.about, 160)
    entry.reason = text(op.reason, 500)
    return { entry }
  }
  if (['fact', 'value_change', 'correction', 'plan_progress'].includes(kind)) {
    const s = graph.snapshots.find(
      (s) =>
        s.snapshotId === op.snapshotId &&
        s.subjectId === op.subjectId &&
        allowed.snapshots.some((a) => a.snapshotId === s.snapshotId),
    )
    requireFit(s, 'snapshot_subject')
    const part = s.occurrences.find((o) => o.refId === op.occurrenceId)
    requireFit(part, 'wrong_occurrence')
    const fresh = turns.filter((t) => freshIds.includes(t.id) && evidence.some((e) => e.turnId === t.id))
    const clauses = fresh.flatMap((t) => t.text.match(/[^.!?。！？;\n]+[.!?。！？;]?/g) ?? []).filter(Boolean)
    const valueClauses = clauses.filter((c) => typeof op.value === 'string' && literalSpan(c, op.value))
    const completedClause = valueClauses.find(doneToday)
    const accomplished = kind !== 'plan_progress' && Boolean(completedClause)
    requireFit(
      s.timeSlice === op.timeSlice || (accomplished && ['present', 'past'].includes(op.timeSlice)),
      'wrong_time',
    )
    Object.assign(fields, {
      subjectId: s.subjectId,
      snapshotId: s.snapshotId,
      timeSlice: accomplished ? (op.timeSlice === 'past' ? 'past' : 'present') : s.timeSlice,
      occurrenceId: part.refId,
      about: part.conceptId,
    })
    Object.assign(entry, { subjectId: s.subjectId, snapshotId: s.snapshotId })
    if (kind === 'plan_progress') {
      requireFit(
        s.status === 'planned' && s.timeSlice === 'future' && ['partial', 'complete'].includes(op.progress),
        'not_planned',
      )
      if (op.progress === 'complete') {
        requireFit(
          !profile && part.refId === s.rootRef && op.wholeQuote && evidence.some((e) => e.quote === op.wholeQuote),
          'not_whole_plan',
        )
        const other = new Set(
          graph.snapshots
            .filter((a) => a.subjectId === s.subjectId && a.timeSlice === 'present')
            .flatMap((a) => a.occurrences.map((o) => o.conceptId)),
        )
        const distinctive = s.occurrences.find((o) => o.refId === op.destinationRef && !other.has(o.conceptId))
        requireFit(
          distinctive &&
            [distinctive.label, node(distinctive.conceptId).label, ...(node(distinctive.conceptId).aliases ?? [])].some(
              (l) => typeof l === 'string' && l && norm(op.wholeQuote).includes(norm(l)),
            ),
          'missing_destination_evidence',
        )
        return {
          entry,
          transition: {
            snapshotId: s.snapshotId,
            body: graph.nodes.find((n) => n.id === s.id).body,
            kind: 'complete',
            provenance,
          },
        }
      }
      fields.progress = 'partial'
      fields.value = quotes
    } else {
      fields.attribute = text(op.attribute, 100)
      fields.value = literal(text(op.value, 500), true)
      requireFit(fields.value, 'unquoted_value')
      if (factSplit === true && op.displayFact !== undefined) {
        const cleanDisplayFact = validateDisplayFact(op.displayFact)
        if (cleanDisplayFact) fields.displayFact = cleanDisplayFact
      }
      const visible = graph.snapshots.filter((s) => graph.nodes.some((n) => n.id === s.id && nodeVisibleTo(n, profile)))
      const names = ownerNames(graph, visible, s, part)
      const mentioned = (c, names) => names.some((name) => norm(c).includes(name))
      const peers = visible
        .filter((o) => o.snapshotId !== s.snapshotId)
        .flatMap((other) =>
          other.occurrences
            .filter((p) => p.conceptId === part.conceptId)
            .map((p) => ({ other, p, names: ownerNames(graph, visible, other, p) ?? [] })),
        )
      const ownerClause =
        names &&
        valueClauses.find(
          (c) =>
            mentioned(c, names) &&
            !peers.some((p) => mentioned(c, p.names)) &&
            !/[?？]|아니라|않았|did not|didn't|rather than/i.test(nfc(c)),
        )
      if (names && !ownerClause) {
        entry.kind = 'dream_hold'
        entry.about = part.refId
        entry.reason = 'shared_part_owner_unproven'
        return { entry }
      }
      // Persist the fresh clause that identified the machine and the time, even for a writer which cited only the scalar.
      const cite = (clause) => {
        if (!clause) return
        const t = fresh.find((t) => t.text.includes(clause))
        if (!t) return
        const span = literalSpan(t.text, clause.trim())
        if (!span) return
        if (!evidence.some((e) => e.turnId === t.id && e.start <= span.start && e.end >= span.end))
          evidence.push({ turnId: t.id, ...span })
      }
      cite(ownerClause)
      if (accomplished) cite(completedClause)
      fields.time = op.time == null ? null : anchor(text(op.time, 100))
      requireFit(op.time == null || fields.time, 'unquoted_time')
      const matching = graph.nodes.filter(
        (n) =>
          n.type === 'fact' &&
          !n.supersededBy &&
          n.subjectId === s.subjectId &&
          n.snapshotId === s.snapshotId &&
          n.occurrenceId === part.refId &&
          n.attribute === fields.attribute &&
          (n.scope?.agentProfileId ?? null) === profile,
      )
      if (kind !== 'fact') {
        const old = node(op.priorId)
        requireFit(matching.includes(old) && old.value === op.priorValue, 'prior_mismatch')
        supersede(old)
      } else requireFit(!matching.length, 'existing_value')
      // Correct only a same-room DREAM replacement whose exact previous owner is explicitly unchanged.
      // Do not revive its predecessor: the original attribution may itself have been ungrounded.
      if (accomplished && names)
        for (const { other, p, names: otherNames } of peers) {
          const unchangedClause = clauses.find(
            (c) => unchanged.test(nfc(c)) && mentioned(c, otherNames) && !mentioned(c, names),
          )
          if (
            !unchangedClause ||
            !valueClauses.some(
              (c) => mentioned(c, names) && /늘린 건|늘린 것은|바꾼 건|교체한 건|actually|rather|was the/i.test(nfc(c)),
            )
          )
            continue
          const candidates = graph.nodes.filter(
            (n) =>
              allowed.nodes.some((a) => a.id === n.id) &&
              n.type === 'fact' &&
              !n.supersededBy &&
              other.subjectId === s.subjectId &&
              n.snapshotId === other.snapshotId &&
              n.occurrenceId === p.refId &&
              n.value === fields.value &&
              n.attribute === fields.attribute &&
              (n.scope?.agentProfileId ?? null) === profile &&
              graph.membrainLog?.some(
                (r) =>
                  !r.revertedAt &&
                  r.kind === 'dream_value_change' &&
                  r.provenance?.conversationId === conversationId &&
                  r.provenance.evidence?.some((e) =>
                    turns.some(
                      (t) =>
                        !freshIds.includes(t.id) &&
                        t.id === e.turnId &&
                        t.text.includes(e.quote) &&
                        !mentioned(t.text, otherNames) &&
                        !mentioned(t.text, names),
                    ),
                  ) &&
                  r.added?.some((a) => a.key === n.id) &&
                  r.changes?.some((ch) => ch.after?.supersededBy === n.id),
              ),
          )
          if (candidates.length === 1) {
            cite(unchangedClause)
            supersede(candidates[0])
          }
        }
    }
    make(id, kind === 'plan_progress' ? 'plan_progress' : 'fact', fields.attribute ?? 'progress', quotes, fields)
    link(id, 'about', s.id)
  } else if (kind === 'schedule' || kind === 'event') {
    const subjectId = text(op.subjectId, 160)
    const target = allowed.snapshots.find((s) => s.subjectId === subjectId) ?? null
    requireFit(target || node(subjectId), 'unknown_subject')
    const time = literal(text(op.time, 200), true)
    requireFit(time, 'unquoted_time')
    make(id, kind, text(op.label, 120), quotes, {
      subjectId,
      time,
      recurrence: op.recurrence == null ? null : text(op.recurrence, 200),
    })
    if (op.priorId) {
      const prior = node(op.priorId)
      requireFit(prior.type === kind && prior.subjectId === subjectId, 'wrong_event')
      supersede(prior)
    }
    entry.subjectId = subjectId
  } else if (kind === 'source_statement' || kind === 'world_observation') {
    const direct = kind === 'world_observation',
      topic = anchor(text(op.topic, 160)) ?? op.topic,
      statement = literal(text(op.statement, 1000), true) ?? (direct ? contiguousStatement(op.statement) : null)
    // The topic may have been established by a preceding operation or turn. Only reuse the exact host-owned subject in this room/scope.
    const knownTopic =
      direct &&
      graph.nodes.some(
        (n) =>
          n.id === 'dream-' + digest(JSON.stringify([profile, conversationId, 'world_subject', nfc(topic)])) &&
          n.type === 'world_subject' &&
          nfc(n.label) === nfc(topic) &&
          !isProhibitedRecord(n) &&
          nodeVisibleTo(n, profile),
      )
    requireFit((knownTopic || literal(topic)) && statement, 'unquoted_statement')
    requireFit(
      (direct ? !op.source && !op.mode : op.mode === 'reported') &&
        (direct ? ['past', 'present', 'future'] : ['past', 'present', 'future', 'unknown']).includes(
          direct || op.statedTimeSlice === undefined ? op.timeSlice : op.statedTimeSlice,
        ) &&
        ['physical', 'virtual'].includes(op.layer),
      'invalid_statement',
    )
    const ensure = (type, label, scopeId = conversationId) => {
      const key = 'dream-' + digest(JSON.stringify([profile, scopeId, type, nfc(label)]))
      if (!graph.nodes.some((n) => n.id === key) && !entry.added.some((r) => r.key === key))
        make(key, type, label, label, { layer: op.layer })
      return key
    }
    if (direct) {
      requireFit(
        !allowed.snapshots.some((s) =>
          s.occurrences.some((o) => [o.label, o.conceptId].some((l) => l && norm(topic).includes(norm(l)))),
        ),
        'use_scoped_fact',
      )
      requireFit(op.parts === undefined || (Array.isArray(op.parts) && op.parts.length <= 20), 'invalid_parts')
      const parts = [...new Set((op.parts ?? []).map((v) => literal(text(v, 100))))]
      requireFit(parts.every(Boolean), 'unquoted_part')
      const basisToSlice = { completed: 'past', ongoing: 'present', intended: 'future' }
      requireFit(
        typeof op.temporalBasis === 'string' && Object.hasOwn(basisToSlice, op.temporalBasis) && basisToSlice[op.temporalBasis] === op.timeSlice,
        'time_basis_mismatch',
      )
      // A part's id includes its owner, not merely its display name. Never cross room or profile.
      const ownSubject = (n) =>
        n.type === 'world_subject' &&
        n.id === 'dream-' + digest(JSON.stringify([profile, conversationId, 'world_subject', nfc(n.label)]))
      const partIds = new Set(
        graph.edges
          .filter((e) => e.relation === 'includes-part')
          .flatMap((e) => {
            const attachment = graph.nodes.find((f) => f.id === e.source)
            const owner = graph.nodes.find((n) => n.id === attachment?.subjectId && ownSubject(n))
            const p = graph.nodes.find((n) => n.id === e.target && n.type === 'world_part')
            return owner &&
              p &&
              norm(p.label.split(/[（(]/)[0]) === norm(topic.split(/[（(]/)[0]) &&
              (!op.ownerTopic || nfc(owner.label) === nfc(op.ownerTopic))
              ? [p.id]
              : []
          }),
      )
      requireFit(partIds.size <= 1, 'ambiguous_world_part')
      // A purpose may refer to the equipment's *configuration* rather than an independently inventoried part.
      // Only re-use its owner when an accepted present configuration is itself quoted in this evidence.
      const owner = op.ownerTopic && graph.nodes.find((n) => ownSubject(n) && nfc(n.label) === nfc(op.ownerTopic))
      const configuredOwner =
        owner &&
        !partIds.size &&
        op.temporalBasis === 'intended' &&
        graph.nodes.some(
          (n) =>
            n.subjectId === owner.id &&
            n.type === 'fact' &&
            !n.supersededBy &&
            n.timeSlice === 'present' &&
            n.layer === 'physical' &&
            typeof n.value === 'string' &&
            literalSpan(n.value, topic) &&
            literal(n.value, true),
        )
          ? owner.id
          : null
      if (op.ownerTopic) requireFit(partIds.size === 1 || configuredOwner, 'unknown_world_part')
      const subjectId = [...partIds][0] ?? configuredOwner ?? ensure('world_subject', topic)
      entry.subjectId = subjectId
      const cleanDisplayFact = factSplit === true && op.displayFact !== undefined ? validateDisplayFact(op.displayFact) : null
      make(id, 'fact', topic, statement, {
        topic,
        subjectId,
        about: subjectId,
        value: statement,
        ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        timeSlice: op.timeSlice,
        layer: op.layer,
      })
      link(id, 'about', subjectId)
      for (const p of parts) {
        const partId = ensure('world_part', p, subjectId)
        link(id, 'includes-part', partId)
      }
    } else {
      const source = anchor(text(op.source, 160))
      requireFit(source, 'unquoted_source')
      requireFit(op.claimBasis === 'explicit_attribution', 'not_attributed')
      // Legacy timeSlice describes the utterance, never the reported content.
      const stated = op.statedTimeSlice === undefined ? op.timeSlice : op.statedTimeSlice
      requireFit(op.timeSlice === undefined || op.timeSlice === stated, 'conflicting_stated_time')
      const referenced = op.referencedTimeSlice === undefined ? 'unknown' : op.referencedTimeSlice
      requireFit(['past', 'present', 'future', 'unknown'].includes(referenced), 'invalid_referenced_time')
      if (referenced !== 'unknown') {
        const cue = text(op.referencedTimeQuote, 1000)
        requireFit(literalSpan(statement, cue), 'unquoted_referenced_time')
        const cueNfc = nfc(cue)
        // An isolated, unambiguous time adverb cannot be assigned to the opposite slice.
        const explicit = /^(?:현재|지금|currently|now|at present)$/iu.test(cueNfc)
          ? 'present'
          : /^(?:어제|예전|과거|yesterday|previously)$/iu.test(cueNfc)
            ? 'past'
            : /^(?:내일|향후|앞으로|tomorrow)$/iu.test(cueNfc)
              ? 'future'
              : null
        requireFit(!explicit || explicit === referenced, 'referenced_time_mismatch')
      }
      const carrier = ensure('statement_source', source)
      const sourceNfc = nfc(source)
      const statementNfc = nfc(statement)
      make(id, 'source_statement', topic, statement, {
        topic,
        statement,
        source,
        mode: 'reported',
        statedTimeSlice: turns.some(
          (t) =>
            freshIds.includes(t.id) &&
            nfc(t.text)
              .split(/[.!?。！？;\n]+/)
              .some(
                (c) =>
                  c.includes(sourceNfc) &&
                  c.includes(statementNfc) &&
                  /라고\s*한\s*것|라고\s*(?:말했|했었)|이미.{0,50}말했|already said|previously stated/i.test(c),
              ),
        )
          ? 'past'
          : stated,
        referencedTimeSlice: referenced,
        layer: op.layer,
      })
      link(carrier, 'states', id)
    }
  } else if (kind === 'new_thing') {
    const label = literal(text(op.label, 120), true)
    requireFit(label, 'unquoted_label')
    make(id, 'concept_handle', label, quotes)
  } else if (kind === 'term_sense' || kind === 'document_claim') {
    const sense = kind === 'term_sense'
    const nameIn = text(sense ? op.term : op.carrier, 160),
      boundIn = text(sense ? op.boundary : op.locator, 200),
      name = anchor(nameIn) ?? nameIn,
      bound = anchor(boundIn) ?? boundIn
    const assertion = literal(text(sense ? op.definition : op.claim), true)
    requireFit(assertion, 'unquoted_assertion')
    const known = (key) =>
      literal(key) ||
      allowed.nodes.some((n) => nfc(n.carrier) === nfc(name) && nfc(n.locator) === nfc(bound) && [nfc(n.carrier), nfc(n.locator)].includes(nfc(key)))
    requireFit(known(name) && known(bound), 'unquoted_context')
    const holder = sense ? bound : name,
      holderType = sense ? 'Boundary' : 'DocumentCarrier'
    const holderId = 'dream-' + digest(JSON.stringify([holderType, profile, nfc(holder)]))
    if (!graph.nodes.some((n) => n.id === holderId))
      make(holderId, holderType, holder, holder, { layer: sense ? 'virtual' : 'physical' })
    if (sense) {
      make(id, 'ConceptSense', name, assertion, { term: name, boundary: bound, definition: assertion })
      link(id, 'in-boundary', holderId)
    } else {
      const concept = text(op.concept, 160)
      make(id, 'document_claim', concept, assertion, { carrier: name, locator: bound, claim: assertion, concept })
      link(holderId, 'states', id)
    }
  }
  return { entry }
}
