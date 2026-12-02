import { resolveEvidence, literalSpan } from './egdesk-membrain-dream-evidence.mjs'
// Host-only compiler. No model-provided patches, ids for new rows, paths, scope or permissions.
import { createHash } from 'node:crypto'
import { nodeVisibleTo } from './egdesk-ontology-agent-scope.mjs'
const digest = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24)
const requireFit = (v, code) => {
  if (!v) throw new Error(code)
}
const text = (v, max = 2000) => {
  requireFit(typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'), 'invalid_text')
  return v.trim()
}
const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
export function dreamSlice(graph, window, profile) {
  const nodes = graph.nodes.filter((n) => nodeVisibleTo(n, profile)),
    words = norm(window.map((t) => t.text + ' ' + (t.answer ?? '')).join(' '))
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
  const snapshots = graph.snapshots.filter(
    (s) =>
      nodes.some((n) => n.id === s.id) &&
      (ids.has(s.id) ||
        s.occurrences.some((o) => ids.has(o.conceptId) || words.includes(norm(o.label || o.conceptId)))),
  )
  const subjects = new Set(snapshots.map((s) => s.subjectId))
  const all = graph.snapshots.filter((s) => subjects.has(s.subjectId) && nodes.some((n) => n.id === s.id))
  for (const s of all) {
    ids.add(s.id)
    for (const o of s.occurrences) ids.add(o.conceptId)
  }
  for (const n of nodes)
    if (
      subjects.has(n.subjectId) ||
      ids.has(n.about) ||
      [n.term, n.boundary, n.carrier, n.concept].some((l) => typeof l === 'string' && l && words.includes(norm(l)))
    )
      ids.add(n.id)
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
          statedTimeSlice,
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
          statedTimeSlice,
          recurrence,
          supersededBy,
        }),
      ),
  }
}
export function compileDream({ graph, op, turns, freshIds, conversationId, profile = null, allowed, at }) {
  requireFit(
    op && typeof op === 'object' && Array.isArray(op.evidence) && op.evidence.length > 0 && op.evidence.length <= 12,
    'missing_evidence',
  )
  const evidence = op.evidence.map((e) => {
    const t = turns.find((t) => t.id === e?.turnId)
    return resolveEvidence(t, e)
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
  const kind = op.kind,
    allowedKinds = [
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
  const key = digest(JSON.stringify([conversationId, profile, op]))
  const id = 'dream-' + key
  const provenance = {
    confirmationId: id,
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
      const n = graph.nodes.find((n) => n.id === nodeId && nodeVisibleTo(n, profile))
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
      summary: body.slice(0, 160),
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
    link(id, 'supersedes', old.id)
    entry.changes.push({
      collection: 'nodes',
      key: old.id,
      before: {},
      absentBefore: ['supersededBy'],
      after: { supersededBy: id },
    })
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
    requireFit(s.timeSlice === op.timeSlice, 'wrong_time')
    Object.assign(fields, {
      subjectId: s.subjectId,
      snapshotId: s.snapshotId,
      timeSlice: s.timeSlice,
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
      // A single new scalar cannot express which of two machines changed from one value to another.
      // Use the whole cited fresh turn, not only the fragment a writer volunteered. Exact replacement still uses value_change.
      if (
        kind === 'fact' &&
        allowed.snapshots.some(
          (other) =>
            other.subjectId === s.subjectId &&
            other.snapshotId !== s.snapshotId &&
            other.occurrences.some((o) => o.conceptId === part.conceptId),
        )
      ) {
        const scalar = /^(\d+(?:[.,]\d+)?)\s*([\p{L}%]+)$/u.exec(fields.value)
        if (scalar) {
          const quantities = new Set()
          for (const t of turns.filter((t) => freshIds.includes(t.id) && evidence.some((e) => e.turnId === t.id))) {
            for (const m of t.text.matchAll(/(\d+(?:[.,]\d+)?)\s*([a-zA-Z%]+)/gu)) {
              if (m[2].toLowerCase() === scalar[2].toLowerCase()) quantities.add(m[1])
            }
          }
          if (quantities.size > 1 && quantities.has(scalar[1])) {
            entry.kind = 'dream_hold'
            entry.about = part.refId
            entry.reason = 'shared_part_multiple_values'
            return { entry }
          }
        }
      }
      fields.time = op.time == null ? null : text(op.time, 100)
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
      statement = literal(text(op.statement, 1000), true)
    // The topic may have been established by a preceding operation or turn. Only reuse the exact host-owned subject in this room/scope.
    const knownTopic =
      direct &&
      graph.nodes.some(
        (n) =>
          n.id === 'dream-' + digest(JSON.stringify([profile, conversationId, 'world_subject', topic])) &&
          n.type === 'world_subject' &&
          n.label === topic &&
          nodeVisibleTo(n, profile),
      )
    requireFit((knownTopic || literal(topic)) && statement, 'unquoted_statement')
    requireFit(
      (direct ? !op.source && !op.mode : op.mode === 'reported') &&
        (direct ? ['past', 'present', 'future'] : ['past', 'present', 'future', 'unknown']).includes(op.timeSlice) &&
        ['physical', 'virtual'].includes(op.layer),
      'invalid_statement',
    )
    const ensure = (type, label, scopeId = conversationId) => {
      const key = 'dream-' + digest(JSON.stringify([profile, scopeId, type, label]))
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
      requireFit(
        { completed: 'past', ongoing: 'present', intended: 'future' }[op.temporalBasis] === op.timeSlice,
        'time_basis_mismatch',
      )
      const subjectId = ensure('world_subject', topic)
      entry.subjectId = subjectId
      make(id, 'fact', topic, statement, {
        topic,
        subjectId,
        about: subjectId,
        value: statement,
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
      const carrier = ensure('statement_source', source)
      make(id, 'source_statement', topic, statement, {
        topic,
        statement,
        source,
        mode: 'reported',
        statedTimeSlice: op.timeSlice,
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
      allowed.nodes.some((n) => n.carrier === name && n.locator === bound && [n.carrier, n.locator].includes(key))
    requireFit(known(name) && known(bound), 'unquoted_context')
    const holder = sense ? bound : name,
      holderType = sense ? 'Boundary' : 'DocumentCarrier'
    const holderId = 'dream-' + digest(JSON.stringify([holderType, profile, holder]))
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
