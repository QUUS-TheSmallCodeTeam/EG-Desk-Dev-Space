import { compactText, uniqueOptions } from './egdesk-decision-questions.mjs'

// Round l 6th pass (L144; behind EGDESK_MEMBRAIN_STRUCTURE_QUESTION for the plan-change part question and EGDESK_MEMBRAIN_REPLACE for the dropped question).
// Fewer options so the decision model's probability does not split over many similar parts: the first question lists only the BRANCHES of a composition (a part just under
// the root, or a part that has parts of its own; the leaves under a branch are named in that branch's option text, at most MAX_BELOW_NAMES of them, plus the concept's aliases).
// Choosing a branch means everything below it changes with it (the L141 store rule). A branch that has parts below is asked about once more (INSIDE question): the whole branch,
// or one part inside it; an unsure second answer picks nothing. Code builds the lists and reads the answers with the usual thresholds; it never decides by words.
export const MAX_BELOW_NAMES = 5
export const MAX_ALIASES = 4
export const MAX_INSIDE = 30
export const BRANCH_WHOLE = label => `All of "${compactText(label, 70)}"`
export const INSIDE_QUESTION_PART = label => `The message replaces something in "${label}". Is it all of "${label}" (everything in it changes together), or only one listed part inside it? "X 말고 Y" or "X 대신 Y" replaces X: if X is "${label}" itself, choose the option that says all of it.`
export const INSIDE_QUESTION_DROPPED = label => `The Message says something in "${label}" changed. Is all of "${label}" replaced or gone (everything in it), or only one listed part inside it? Choose the option that says all of it if the Message replaces "${label}" itself.`

/** → { branches: [{ occurrence, below: [occurrence] }], belowOf(refId), aliasesOf(occurrence) } from the occurrences of ONE snapshot. */
export function branchView(occurrences, nodes, labelOf) {
  const list = (Array.isArray(occurrences) ? occurrences : []).filter(item => item && item.refId != null)
  const children = new Map()
  for (const item of list) if (item.parentRef != null) children.set(item.parentRef, [...(children.get(item.parentRef) ?? []), item])
  const rootRefs = new Set(list.filter(item => item.parentRef == null).map(item => item.refId))
  const belowOf = refId => {
    const out = []
    const seen = new Set([refId])
    for (const queue = [refId]; queue.length;) for (const child of children.get(queue.shift()) ?? []) if (!seen.has(child.refId)) { seen.add(child.refId); out.push(child); queue.push(child.refId) }
    return out
  }
  const aliasesOf = occurrence => {
    const node = nodes.get(occurrence?.conceptId)
    const own = labelOf(occurrence)
    const ownNfc = own.normalize('NFC')
    const names = [...(Array.isArray(node?.aliases) ? node.aliases : []), node?.label]
    return [...new Set(names.filter(name => typeof name === 'string' && name.trim() && name.trim().normalize('NFC') !== ownNfc).map(name => compactText(name.trim(), 40)))].slice(0, MAX_ALIASES)
  }
  const branches = list.filter(item => item.parentRef != null && (rootRefs.has(item.parentRef) || children.has(item.refId))).map(item => ({ occurrence: item, below: belowOf(item.refId) }))
  return { branches, belowOf, aliasesOf }
}

/** The option text of a branch: the base text, the names below it (at most MAX_BELOW_NAMES) and the concept's aliases. */
export function branchDescription(base, { below, aliases, labelOf }) {
  const names = [...new Set(below.map(labelOf))]
  const held = names.length ? ` Holds: ${names.slice(0, MAX_BELOW_NAMES).join(', ')}${names.length > MAX_BELOW_NAMES ? ` and ${names.length - MAX_BELOW_NAMES} more` : ''}; they change with it.` : ''
  return `${base}${held}${aliases.length ? ` Also called: ${aliases.join(', ')}.` : ''}`
}

/** The INSIDE question's options: the whole branch first, then the parts inside it (at most MAX_INSIDE). */
export function insideOptions(branchEntry, { labelOf, aliasesOf }) {
  const label = labelOf(branchEntry.occurrence)
  return uniqueOptions([
    { label: BRANCH_WHOLE(label), description: `The whole of "${label}" with everything in it is what the message means.`, item: branchEntry.occurrence },
    ...branchEntry.below.slice(0, MAX_INSIDE).map(item => {
      const aliases = aliasesOf(item)
      return { label: labelOf(item), description: `A part inside "${label}" only.${aliases.length ? ` Also called: ${aliases.join(', ')}.` : ''}`, item }
    })])
}
