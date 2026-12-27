// Reading remembered facts after a value conflict (round o, lane CONFLICTREAD; flag EGDESK_MEMBRAIN_CONFLICT, default off; off = nothing here is called).
// The writer (egdesk-membrain-conflict.mjs) records a replaced value as superseded and an undecidable disagreement as two facts joined by a contradicts relation.
// This is the reader side: what an engine turn is given. Code decides facts only (relations and flags on nodes), never words:
//   1. a fact that is superseded is left out, unless the person confirmed it (what the person confirmed is never hidden);
//   2. two facts that contradict each other are given together, each with its as-of time and source, marked as a disagreement;
//   3. the mark is an English note to the engine (not person-facing copy). It tells the engine not to pick a side.
//   4. the value that replaced another one says what it was before ("전에는: ..."), so an old value is only ever read as an old value (only with EGDESK_MEMBRAIN_CORRECTED_VALUES: the store marks the graph).

import { isProhibitedRecord, prohibitedValueFactIds, untoldFactIds } from './egdesk-ontology-agent-scope.mjs'
// The other thing a read leaves out: memories the upkeep put away and, with flag EGDESK_MEMORY_UPKEEP, those whose date has passed.
export { isReplacedByUpkeep, toldGraph } from './egdesk-memory-expiry.mjs'

export const CONFLICT_READ_NOTE = 'Disagreement between recorded facts: this fact and the fact(s) listed below contradict each other, and nothing recorded shows which one is right. Do not resolve it yourself and do not pick one: tell the person that the records disagree, give each with its time and source, and ask which one is right.'
export const CONFLICT_READ_FORMER_NOTE = 'What this was before it was replaced. History only: never state it as the current value; when the person needs it, say it as what it was before.'
export const CONFLICT_READ_FORMER_MARK = '전에는: '
export const CONFLICT_READ_VALUE_CHARS = 300
export const CONFLICT_READ_MAX_PARTNERS = 3
export const CONFLICT_READ_MAX_FORMER = 3
export const CONFLICT_READ_FORMER_SUMMARY_CHARS = 120

const INACTIVE_FACT_STATUSES = new Set(['retracted', 'superseded'])
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const safeStr = value => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '')
const oneLine = (value, max) => {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : ''
  if (text.length <= max) return text
  let end = Math.max(1, max - 1)
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return `${text.slice(0, end)}…`
}

/**
 * conflictReadView(graph) → { hidden: Set<id>, notes: Map<id, string>, former: Map<id, { text, summary }> }
 * hidden: fact nodes that carry supersededBy (auto or person-superseded) or status retracted/superseded (unless explicitly confirmed by the person).
 * notes: for a fact in a contradicts relation (both sides still shown), the text to append.
 * former: for a shown fact that replaced hidden one(s), what it was before (newest first): the text to append and the short form for the summary. Empty unless the graph is marked (correctedValues.on).
 * A fact counts as confirmed by the person unless its change record says it was written automatically (same rule as the writer's priorFacts). Never throws.
 */
export function conflictReadView(graph) {
  const hidden = new Set(), notes = new Map(), former = new Map()
  if (!record(graph)) return { hidden, notes, former }
  const blockedIds = new Set()
  for (const list of [graph.prohibitions, graph.tombstones, graph.doNotRemember, graph.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const r of list) {
      const id = typeof r === 'string' ? r.trim() : (record(r) ? (r.factId ?? r.nodeId ?? r.targetId ?? r.id) : null)
      if (typeof id === 'string' && id.trim()) blockedIds.add(id.trim())
    }
  }
  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : []
  for (const id of untoldFactIds(graph)) blockedIds.add(id)
  for (const id of prohibitedValueFactIds(graph)) blockedIds.add(id)
  for (const node of rawNodes) {
    if (record(node) && isProhibitedRecord(node) && typeof node.id === 'string' && node.id.trim()) blockedIds.add(node.id.trim())
  }
  const nodes = []
  for (const node of rawNodes) {
    if (!record(node) || node.type !== 'fact' || typeof node.id !== 'string' || node.id.length === 0) continue
    if (isProhibitedRecord(node) || blockedIds.has(node.id) || blockedIds.has(node.about) || blockedIds.has(node.subjectId)) {
      hidden.add(node.id)
      continue
    }
    nodes.push(node)
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : []
  const rowByNodeId = new Map()
  for (const row of log) {
    if (!record(row) || row.revertedAt || !Array.isArray(row.added)) continue
    for (const item of row.added) {
      if (item?.collection === 'nodes' && typeof item.key === 'string' && !rowByNodeId.has(item.key)) rowByNodeId.set(item.key, row)
    }
  }
  const isPersonProtected = node => node?.humanDecision === true || node?.protectedByHuman === true || (typeof node?.decisionOwner === 'string' && ['person', 'human', 'user'].includes(node.decisionOwner.toLowerCase()))
  const isExplicitlyPersonConfirmed = (node, row) => isPersonProtected(node) ||
    row?.provenance?.confirmedByPerson === true ||
    (record(row?.provenance) && row.provenance.auto !== true && typeof row.provenance.confirmationId === 'string' && row.provenance.confirmationId.trim().length > 0)
  const personSuperseded = new Set()
  for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
    if (record(edge) && edge.relation === 'supersedes' && edge.resolvedBy === 'person' && typeof edge.target === 'string' && edge.target.length > 0 && edge.source !== edge.target) {
      personSuperseded.add(edge.target)
    }
  }
  const info = new Map()
  for (const node of nodes) {
    const row = rowByNodeId.get(node.id) ?? null
    const auto = !isPersonProtected(node) && row?.provenance?.auto === true && row.provenance.confirmedByPerson !== true
    const cleanAt = typeof row?.at === 'string' ? (oneLine(row.at, 80) || null) : null
    const cleanChangeId = typeof row?.changeId === 'string' ? (oneLine(row.changeId, 80) || null) : null
    info.set(node.id, { at: cleanAt, auto, changeId: cleanChangeId })
    // The change log is bounded (200 rows): without its row nobody can tell who wrote a replaced fact, and it is still a replaced one unless the node itself says the person protected it
    if (typeof node.supersededBy === 'string' && node.supersededBy && node.supersededBy !== node.id && (auto || personSuperseded.has(node.id) || (!row && !isPersonProtected(node)))) hidden.add(node.id)
    const status = typeof node.status === 'string' ? node.status.trim().toLowerCase() : ''
    if (INACTIVE_FACT_STATUSES.has(status) && (!isExplicitlyPersonConfirmed(node, row) || personSuperseded.has(node.id))) hidden.add(node.id)
  }
  const partners = new Map()
  const join = (a, b) => { if (!partners.has(a)) partners.set(a, []); const list = partners.get(a); if (!list.includes(b)) list.push(b) }
  for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
    if (!record(edge) || edge.relation !== 'contradicts' || !byId.has(edge.source) || !byId.has(edge.target) || edge.source === edge.target) continue
    if (hidden.has(edge.source) || hidden.has(edge.target)) continue
    join(edge.source, edge.target); join(edge.target, edge.source)
  }
  const describe = id => {
    const node = byId.get(id), meta = info.get(id)
    const value = oneLine(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary, CONFLICT_READ_VALUE_CHARS)
    return `as of ${meta.at ?? 'an unknown time'}, source: ${meta.auto ? 'recorded automatically from a conversation' : 'confirmed by the person'}${meta.changeId ? ` (change ${meta.changeId})` : ''}: ${value}`
  }
  for (const [id, others] of partners) {
    const lines = [CONFLICT_READ_NOTE, `This fact, ${describe(id)}`, ...others.slice(0, CONFLICT_READ_MAX_PARTNERS).map(other => `Contradicted by, ${describe(other)}`)]
    notes.set(id, lines.join('\n'))
  }
  if (graph.correctedValues?.on !== true) return { hidden, notes, former }
  // What a shown value replaced, followed back link by link. Only a replaced value left out above is told; one with the same words is no earlier value,
  // and neither is one that another shown value of the same thing says too. One of a thing something was forgotten about since (quiet) is not told: it may say what was forgotten.
  const replacedBy = new Map(), quiet = new Set(graph.correctedValues.quiet ?? [])
  for (const node of nodes) if (hidden.has(node.id) && typeof node.supersededBy === 'string' && node.supersededBy) replacedBy.set(node.supersededBy, [...(replacedBy.get(node.supersededBy) ?? []), node])
  const valueOf = node => (typeof node.value === 'string' && node.value.trim() ? node.value : node.summary)
  const thingOf = node => node.about ?? node.subjectId ?? null
  for (const node of nodes) {
    if (hidden.has(node.id) || !replacedBy.has(node.id)) continue
    const shown = nodes.filter(item => item === node || (!hidden.has(item.id) && thingOf(item) !== null && thingOf(item) === thingOf(node)))
    const seen = new Set([node.id]), told = new Set(shown.map(item => normalizeRecallKey(valueOf(item)))), older = []
    for (let step = [node.id]; step.length && older.length < CONFLICT_READ_MAX_FORMER;) {
      const before = step.flatMap(id => replacedBy.get(id) ?? []).filter(item => !seen.has(item.id))
      for (const item of before) {
        seen.add(item.id)
        const key = normalizeRecallKey(valueOf(item))
        if (key && !told.has(key) && !quiet.has(item.id) && older.length < CONFLICT_READ_MAX_FORMER) { told.add(key); older.push(item) }
      }
      step = before.map(item => item.id)
    }
    if (!older.length) continue
    former.set(node.id, {
      text: [CONFLICT_READ_FORMER_NOTE, ...older.map(item => `${CONFLICT_READ_FORMER_MARK}${oneLine(valueOf(item), CONFLICT_READ_VALUE_CHARS)} (recorded ${info.get(item.id).at ?? 'at an unknown time'}, replaced ${oneLine(item.supersededAt, 80) || 'at an unknown time'})`)].join('\n'),
      summary: `${CONFLICT_READ_FORMER_MARK}${oneLine(valueOf(older[0]), CONFLICT_READ_FORMER_SUMMARY_CHARS)}`,
    })
  }
  return { hidden, notes, former }
}

// The change kinds in which the person says or decides the value.
const PERSON_ROW_KINDS = new Set(['person_record', 'person_edit', 'conflict_resolve', 'seed_import'])
/** The person decided, wrote or confirmed this fact: nothing in the background replaces it or puts it away (flag EGDESK_MEMORY_UPKEEP). */
export function isPersonConfirmedNode(graph, node) {
  if (!record(node)) return false
  if (node.humanDecision === true || node.protectedByHuman === true || ['person', 'human', 'user'].includes(String(node.decisionOwner ?? '').trim().toLowerCase())) return true
  return (Array.isArray(graph?.membrainLog) ? graph.membrainLog : []).some(row => record(row) && !row.revertedAt && Array.isArray(row.added)
    && row.added.some(item => item?.collection === 'nodes' && item.key === node.id)
    && (row.provenance?.confirmedByPerson === true || PERSON_ROW_KINDS.has(row.kind) || (row.provenance?.auto !== true && Boolean(row.provenance?.confirmationId))))
}

const RECALL_STOPWORDS = new Set([
  '뭐야', '뭔가요', '무엇', '언제', '언제야', '어디', '어디야', '누구', '누구야', '어때', '어떻게', '알려줘', '알려', '보여줘', '확인',
  '지금', '현재', '관련', '대해', '대한', '있어', '없어', '인가요', '인가', '인지', '돼', '됐어', '그', '그거', '거기', '그쪽', '그분', '해당',
  'what', 'when', 'where', 'who', 'how', 'the', 'is', 'are', 'for', 'about',
])
const KO_PARTICLE_RE = /(?:에서는|으로는|에서도|으로도|까지는|부터는|이랑|에서|으로|까지|부터|한테|에게|처럼|보다|하고|이나|이다|은|는|이|가|을|를|의|에|로|도|만|와|과|랑|야)$/
const ANAPHORA_RE = /(?:^|[\s])(?:그\s*서버|그\s*프로젝트|그\s*환경|그\s*주제|그거|그것|거기|그쪽|그분|해당)(?:$|[\s은는이가을를의에로도만와과])/

export function normalizeRecallKey(raw) {
  return safeStr(raw).normalize('NFKC').toLowerCase().replace(/[\s\-_·.,/?!()[\]{}:;"']+/g, '')
}

function aliasReadabilityScore(text) {
  let score = 0
  if (/\s/.test(text)) score += 2
  if (/[A-Z]/.test(text) && /[a-z]/.test(text)) score += 2
  else if (/[A-Z]/.test(text) && text.length <= 6) score += 1
  return score
}

/** Case- and spacing-insensitive alias deduplication that preserves readable forms. */
export function dedupeConflictCandidateAliases(node) {
  const raw = [
    ...(Array.isArray(node?.aliases) ? node.aliases : []),
    ...(Array.isArray(node?.abbreviations) ? node.abbreviations : []),
  ]
  const out = []
  const indexByKey = new Map()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.normalize('NFKC').replace(/\s+/g, ' ').trim()
    if (!clean) continue
    const key = clean.toLowerCase().replace(/\s+/g, '')
    if (!key) continue
    if (!indexByKey.has(key)) {
      indexByKey.set(key, out.length)
      out.push(clean)
    } else {
      const idx = indexByKey.get(key)
      if (aliasReadabilityScore(clean) > aliasReadabilityScore(out[idx])) out[idx] = clean
    }
  }
  return out
}

/** Filters links to known non-self targets and removes duplicate { type, to } pairs. */
export function dedupeConflictCandidateLinks(rawLinks, known, selfId) {
  const out = []
  if (!known || typeof known.has !== 'function') return out
  const seen = new Set()
  for (const link of Array.isArray(rawLinks) ? rawLinks : []) {
    if (!record(link) || !known.has(link.to) || link.to === selfId) continue
    const typeKey = typeof link.type === 'string' ? link.type : link.type == null ? '' : null
    if (typeKey === null) continue
    const sig = `${typeKey}\0${safeStr(link.to)}`
    if (seen.has(sig)) continue
    seen.add(sig)
    out.push(link)
  }
  return out
}

function extractRecallTokens(text) {
  const clean = safeStr(text).normalize('NFKC').trim()
  if (!clean) return { compact: '', tokens: [], bigrams: [] }
  const compact = normalizeRecallKey(clean)
  const rawParts = clean.split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean)
  const tokens = []
  const seen = new Set()
  const push = t => {
    const k = normalizeRecallKey(t)
    if (!k || RECALL_STOPWORDS.has(k) || seen.has(k)) return
    const minLen = /^[\x00-\x7f]+$/.test(k) ? 2 : 2
    if (k.length < minLen) return
    seen.add(k)
    tokens.push(k)
  }
  const baseWords = []
  for (const part of rawParts) {
    const core = part.replace(/\.+$/, '') || part
    const stripped = /[가-힣]/.test(core) ? core.replace(KO_PARTICLE_RE, '') : core
    const primary = stripped.length >= 2 ? stripped : core
    const primaryKey = normalizeRecallKey(primary)
    if (primaryKey) baseWords.push(primaryKey)
    push(primary)
    if (primary !== part) push(part)
    if (/[-_·]/.test(primary)) {
      for (const sub of primary.split(/[-_·]+/)) push(sub)
    }
  }
  const bigrams = []
  const seenBi = new Set()
  for (let i = 0; i + 1 < baseWords.length; i++) {
    const bi = `${baseWords[i]}${baseWords[i + 1]}`
    if (bi.length >= 3 && !seenBi.has(bi)) {
      seenBi.add(bi)
      bigrams.push(bi)
    }
  }
  return { compact, tokens, bigrams }
}

function termMinLen(compact) {
  return /^[\x00-\x7f]+$/.test(compact) ? 3 : 2
}

/**
 * findRecallCandidatesForQuery(candidates, query, options?) -> matched candidates in relevance order.
 * Matches Korean spacing/hyphen variants (e.g. 회사서버 <-> 회사 서버, 오리온-QA <-> 오리온 QA) and merged aliases,
 * optionally pulling in linked facts/snapshots for matched subjects and resolving Korean pronouns from recentQueries.
 */
export function findRecallCandidatesForQuery(candidates, query, options = {}) {
  const { limit = 12, includeLinked = true, recentQueries = [] } = record(options) ? options : {}
  const maxResults = typeof limit === 'number' && Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 12
  if (!Array.isArray(candidates) || !candidates.length || maxResults === 0) return []
  const allowedCandidates = candidates.filter(c => record(c) && typeof c.id === 'string' && !isProhibitedRecord(c))
  if (!allowedCandidates.length) return []
  candidates = allowedCandidates
  const qStr = safeStr(query).normalize('NFKC').trim()
  if (!qStr) return []

  const parsed = extractRecallTokens(qStr)
  if (!parsed.compact) return []
  const tokenSet = new Set([...parsed.tokens, ...parsed.bigrams])

  const scoreTerm = (rawTerm, isTitle, qInfo, qTokenSet) => {
    const tCompact = normalizeRecallKey(rawTerm)
    if (!tCompact) return 0
    const minLen = termMinLen(tCompact)
    if (qInfo.compact === tCompact) return isTitle ? 110 : 100
    if (qTokenSet.has(tCompact) && tCompact.length >= 2) return isTitle ? 95 : 88
    if (tCompact.length >= minLen && qInfo.compact.includes(tCompact)) return isTitle ? 78 : 72
    if (qInfo.compact.length >= termMinLen(qInfo.compact) && tCompact.includes(qInfo.compact)) return isTitle ? 60 : 54
    for (const tok of qInfo.tokens) {
      if (tok.length >= termMinLen(tok) && tCompact.includes(tok)) return isTitle ? 40 : 34
    }
    return 0
  }

  const readCandidateText = c => {
    let body = ''
    if (typeof c?.loadText === 'function') {
      try {
        const loaded = c.loadText()
        if (typeof loaded === 'string') body = loaded
      } catch {}
    }
    return { summaryCompact: normalizeRecallKey(c?.summary), bodyCompact: normalizeRecallKey(body) }
  }

  const scores = new Map()
  const primaryMatchedIds = new Set()
  const textCache = new Map()

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    if (!record(c) || typeof c.id !== 'string') continue
    let s = scoreTerm(c.title, true, parsed, tokenSet)
    for (const alias of Array.isArray(c.aliases) ? c.aliases : []) {
      const aScore = scoreTerm(alias, false, parsed, tokenSet)
      if (aScore > s) s = aScore
    }
    if (s >= 54) primaryMatchedIds.add(c.id)

    const { summaryCompact, bodyCompact } = readCandidateText(c)
    textCache.set(c.id, { summaryCompact, bodyCompact })
    let textHits = 0
    for (const tok of parsed.tokens) {
      if (tok.length < termMinLen(tok)) continue
      if (summaryCompact.includes(tok)) { s += 20; textHits++ }
      else if (bodyCompact.includes(tok)) { s += 15; textHits++ }
    }
    for (const bi of parsed.bigrams) {
      if (summaryCompact.includes(bi)) { s += 18; textHits++ }
      else if (bodyCompact.includes(bi)) { s += 12; textHits++ }
    }
    if (textHits > 0 && s > 0) scores.set(c.id, (scores.get(c.id) ?? 0) + s)
    else if (s > 0) scores.set(c.id, s)
  }

  // Multi-turn Korean pronoun disambiguation when current query has no direct subject match.
  if (primaryMatchedIds.size === 0 && ANAPHORA_RE.test(qStr) && Array.isArray(recentQueries) && recentQueries.length > 0) {
    for (let r = recentQueries.length - 1; r >= 0 && primaryMatchedIds.size === 0; r--) {
      const prevInfo = extractRecallTokens(recentQueries[r])
      if (!prevInfo.compact) continue
      const prevTokenSet = new Set([...prevInfo.tokens, ...prevInfo.bigrams])
      for (const c of candidates) {
        if (!record(c) || typeof c.id !== 'string') continue
        let ps = scoreTerm(c.title, true, prevInfo, prevTokenSet)
        for (const alias of Array.isArray(c.aliases) ? c.aliases : []) {
          const aScore = scoreTerm(alias, false, prevInfo, prevTokenSet)
          if (aScore > ps) ps = aScore
        }
        if (ps >= 54) {
          primaryMatchedIds.add(c.id)
          scores.set(c.id, Math.max(scores.get(c.id) ?? 0, Math.round(ps * 0.75)))
        }
      }
    }
  }

  if (includeLinked && primaryMatchedIds.size > 0) {
    const matchedBranches = new Set()
    const linkedTargets = new Set()
    for (const c of candidates) {
      if (!record(c) || !primaryMatchedIds.has(c.id)) continue
      if (typeof c.branchId === 'string' && c.branchId) matchedBranches.add(c.branchId)
      for (const l of Array.isArray(c.links) ? c.links : []) if (typeof l?.to === 'string') linkedTargets.add(l.to)
    }
    for (const c of candidates) {
      if (!record(c) || typeof c.id !== 'string' || primaryMatchedIds.has(c.id)) continue
      const pointsToMatched = Array.isArray(c.links) && c.links.some(l => primaryMatchedIds.has(l?.to))
      const pointedFromMatched = linkedTargets.has(c.id)
      const sameBranch = typeof c.branchId === 'string' && matchedBranches.has(c.branchId)
      if (!pointsToMatched && !pointedFromMatched && !sameBranch) continue
      let boost = 30
      const cached = textCache.get(c.id) ?? readCandidateText(c)
      for (const tok of parsed.tokens) {
        if (tok.length < termMinLen(tok)) continue
        if (cached.summaryCompact.includes(tok) || cached.bodyCompact.includes(tok)) boost += 25
      }
      scores.set(c.id, (scores.get(c.id) ?? 0) + boost)
    }
  }

  return candidates
    .map((candidate, index) => ({ candidate, index, score: scores.get(candidate?.id) ?? 0 }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, maxResults)
    .map(item => item.candidate)
}

conflictReadView.dedupeAliases = dedupeConflictCandidateAliases
conflictReadView.dedupeLinks = dedupeConflictCandidateLinks
conflictReadView.findRecall = findRecallCandidatesForQuery
