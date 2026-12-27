// When an item is to be read, in one line of the list the decision model chooses from (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, provisional
// name, default off: no candidate gets these fields and the list has no such line). The first choice is made from titles and summaries
// alone, and a rule's title seldom says which work it is for. A person's own rules and guidelines get the line first; an ordinary
// fact gets none unless its record carries one, because a made-up line would only add noise.
import { compactText } from './egdesk-decision-questions.mjs'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const MAX_CHARS = 160
// All the lines of one list together. Some hundred records with a line each would otherwise grow the request a good deal.
export const WHEN_LINES_MAX_CHARS = 4000

/** The two optional fields of a candidate: { whenToRead?, guidance? }. An absent field stays absent. */
export const whenFieldsOf = raw => ({
  ...(typeof raw?.whenToRead === 'string' && raw.whenToRead.trim() ? { whenToRead: compactText(raw.whenToRead, MAX_CHARS) } : {}),
  ...(raw?.guidance === true ? { guidance: true } : {}),
})

/**
 * ontologyWhenToRead(graph) → (node) => { whenToRead?, guidance? } for a graph already limited to what this turn may read.
 * A rule or guideline is told from the structure of its record alone, never from its words: a working rule, a note that was judged a
 * guideline when it was written (its change is still in force), or a preference the person stated. A replaced record is none of these.
 */
export function ontologyWhenToRead(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const labels = new Map(nodes.filter(node => record(node) && typeof node.id === 'string' && typeof node.label === 'string').map(node => [node.id, node.label]))
  const judged = new Set()
  for (const row of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
    if (!record(row) || row.revertedAt || row.provenance?.judged?.kind !== 'guide' || !Array.isArray(row.added)) continue
    for (const item of row.added) if (item?.collection === 'nodes' && typeof item.key === 'string') judged.add(item.key)
  }
  const isGuidance = node => !node.supersededBy && (node.type === 'working_rule' || (node.type === 'person_state' && node.facet === 'preference') ||
    (node.type === 'fact' && (judged.has(node.id) || node.judgedKind === 'guide' || (typeof node.label === 'string' && / · 지침(?: · .+ 전용)?$/.test(node.label)))))
  return node => {
    if (!record(node)) return {}
    const guidance = isGuidance(node)
    const about = compactText(labels.get(node.about) ?? '', 60)
    const line = typeof node.whenToRead === 'string' && node.whenToRead.trim() ? node.whenToRead
      : !guidance ? null : about ? `Read when working on or answering about ${about} (user rule/guideline)`
        : `Read when tasks or replies involve ${compactText(node.label || node.id, 60)} (user rule/guideline)`
    return whenFieldsOf({ whenToRead: line, guidance })
  }
}

/** whenLines(candidates) → Map(candidate → ' | when=…'): the rules first, then the others in their order, until the limit is reached. */
export function whenLines(candidates) {
  const lines = new Map()
  let used = 0
  for (const candidate of [...candidates.filter(item => item.guidance), ...candidates.filter(item => !item.guidance)]) {
    if (!candidate.whenToRead) continue
    const line = ` | when=${candidate.whenToRead}`
    if (used + line.length > WHEN_LINES_MAX_CHARS) break
    lines.set(candidate, line); used += line.length
  }
  return lines
}
