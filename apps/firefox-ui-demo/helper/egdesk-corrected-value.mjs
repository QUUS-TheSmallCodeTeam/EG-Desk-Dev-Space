// A value the person already corrected, about to be written again (flag EGDESK_MEMBRAIN_CORRECTED_VALUES, only with EGDESK_MEMBRAIN_CONFLICT; the ontology store calls this only while it is on).
// Facts only: the same thing and the same words as a replaced fact (refused only when there are no person words at all). Nothing here judges what a sentence means.
export const CORRECTED_VALUE_CODE = 'MEMORY_CORRECTED_VALUE'

const words = value => (typeof value === 'string' ? value.normalize('NFKC').toLowerCase() : '')
// Spacing, the end mark and how the sentence ends (이야, 이다, 입니다) do not make another value; a dot inside a number does (1.5 is not 15).
const squeeze = value => words(value).replace(/\s+/g, '').replace(/[.!?~\u2026]+$/, '').replace(/(?:입니다|이에요|예요|이야|이다|야|다|임)$/, '')
const valuesOf = fact => [fact?.value, fact?.displayFact].filter(value => typeof value === 'string' && value.trim())
const ownerOf = fact => fact?.scope?.agentProfileId ?? null

/**
 * correctedValue(graph, { about, owner, values }) → { old, current } or null.
 * old: a fact about the same thing (common, or the writing Agent's own) with these very words that another fact replaced; current: the fact that stands at the end of that chain.
 * null when a standing fact already says the same words, when the chain ends nowhere, or when nothing was replaced.
 */
export function correctedValue(graph, { about, owner = null, values = [] } = {}) {
  const wanted = new Set(values.map(squeeze).filter(Boolean))
  if (!wanted.size || typeof about !== 'string' || !about) return null
  const says = fact => valuesOf(fact).some(value => wanted.has(squeeze(value)))
  const facts = (Array.isArray(graph?.nodes) ? graph.nodes : []).filter(fact => fact?.type === 'fact' && (fact.about === about || fact.subjectId === about) && [null, owner].includes(ownerOf(fact)))
  const byId = new Map(facts.map(fact => [fact.id, fact]))
  if (facts.some(fact => !fact.supersededBy && says(fact))) return null
  for (const old of facts) {
    if (!old.supersededBy || !says(old)) continue
    const seen = new Set()
    let current = old
    while (current?.supersededBy && !seen.has(current.id)) { seen.add(current.id); current = byId.get(current.supersededBy) }
    if (current && !current.supersededBy) return { old, current }
  }
  return null
}

/**
 * untoldFacts(graph) → { broken, quiet }: the ids of facts whose value is not told as what a current value was before.
 * broken: a chain of replaced values (A → B → C) of which one was forgotten or undone. Its replaced facts are not given to AI.
 * quiet: every fact written up to when anything was forgotten or undone: it may say the same value under another name or in other words, with nothing that links the two. It is only never told as an earlier value.
 * Links and times only, no words. What was found before (graph.correctedValues) stays found, because the change log is bounded. A supersededBy that was put back to null marks a fact whose successor went away.
 */
export function untoldFacts(graph) {
  const next = new Map(), broken = new Set(graph.correctedValues?.broken ?? []), quiet = new Set(graph.correctedValues?.quiet ?? []), written = new Map()
  let gone = ''
  const link = (one, other, lost) => { for (const [from, to] of [[one, other], [other, one]]) next.set(from, [...(next.get(from) ?? []), to]); if (lost) broken.add(one) }
  for (const row of graph.membrainLog ?? []) {
    const lost = row.kind === 'forbid' ? row.at : row.revertedAt
    let factRow = row.kind === 'forbid'
    for (const { collection, key } of [...(row.added ?? []), ...(row.removed ?? [])]) {
      if (typeof key !== 'string') continue
      if (collection === 'nodes') { written.set(key, row.at); continue }
      const [newer, older] = key.split(':supersedes:')
      if (older) { factRow = true; link(newer, older.replace(/:\d+$/, ''), Boolean(lost)) }
      else if (key.includes(':about:')) factRow = true
    }
    if (factRow && typeof lost === 'string' && lost > gone) gone = lost
  }
  const facts = graph.nodes.filter(node => node.type === 'fact')
  for (const fact of facts) {
    if (fact.supersededBy) link(fact.id, fact.supersededBy, false); else if (fact.supersededBy === null) broken.add(fact.id)
    if (gone && gone >= (written.get(fact.id) ?? '')) quiet.add(fact.id)
  }
  const queue = [...broken]
  for (const id of queue) for (const other of next.get(id) ?? []) if (!broken.has(other)) { broken.add(other); queue.push(other) }
  const ids = found => facts.map(fact => fact.id).filter(id => found.has(id))
  return { broken: ids(broken), quiet: ids(quiet) }
}
