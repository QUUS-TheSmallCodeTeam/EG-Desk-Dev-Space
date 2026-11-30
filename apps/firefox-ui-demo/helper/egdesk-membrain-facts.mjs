import { choiceQuestion, compactText, decisionThresholds, readChoice, tableOptions, uniqueOptions } from './egdesk-decision-questions.mjs'
import { RECENT_ONLY_THIS, cleanRecent, conceptPool, decisionInput } from './egdesk-membrain-create.mjs'

// MemBrain's fact memo (round l, L114; flag EGDESK_MEMBRAIN_FACTS, default off, needs EGDESK_MEMBRAIN_ONTOLOGY).
//
// A plain fact the person said about a thing the ontology already has ("NAS 견적 120만 원이었어") is not a plan change and not a new subject, so MemBrain used to record nothing.
// planFact (propose step, writes nothing): the decision model reads one message and chooses (a) whether it states a concrete fact (a value, number, amount, date) about one
// listed real thing, or is something else (a question, an assumption, a request, someone else's thing, a plan or a change of how a thing is set up), and (b) which listed
// target it is about. Code builds the option lists and applies the usual choice thresholds; it never decides by words. After the person confirms, the store's applyFactNote
// writes one fact node (about = the target, the person's words verbatim) and its 'about' edge. No engine turn is needed: the words are not rewritten.
// Question names start with 'membrain_fact' (egdesk-decision-provider-fallback.mjs rests this judgment while the other decision provider answers).

// Person-facing words of this flow (round l, L114; not approved yet). Collected here only.
export const MEMBRAIN_FACT_TEXT = Object.freeze({
  confirm: (title, said) => `"${title}"에 이 사실을 붙여 기록할까요? "${said}"`,
  label: title => `${title} · 사실`,
})

// Round l 5th pass (L138, flag EGDESK_MEMBRAIN_FACT_TARGETS, default off): the candidate list of the target question narrows to the things the person's own records use
// (a concept with an occurrence in some snapshot: a subject, its parts), each with a line saying where it sits. The seed's general concepts (system layers, meta models,
// schemas: no occurrence) are left out, so "메모리는 32GB야" is no longer torn between the general RAM page and the person's 맥북. Words below go to the decision model only.
export const FACT_TARGET_TEXT = Object.freeze({
  usedIn: places => `Used in: ${places.join(', ')}.`,
  placeOf: label => `${label}의 구성`,
})
export const MAX_FACT_PLACES = 3
// L139 (same flag): the "not one of ours" choice is always kept and says so (another company's or person's thing, general talk, or a thing not listed); the 'fact' kind
// also names an already-set figure such as a quote or a price. Decided by the decision model; words go to the decision model only.
export const FACT_NONE_FOCUSED = 'The message is about a thing that is not the person\'s own or is not in the list: another company\'s or another person\'s thing, general talk, or a thing none of the listed ones is.'
export const FACT_KIND_FACT_EXTRA = ' This includes an already settled figure such as a quote, a price or a cost.'

export const FACT_NONE = '목록에 없음'
export const FACT_KINDS = Object.freeze({
  fact: 'The message states a concrete fact (a value, number, amount, date or specification) as true about one real thing of the person that is listed in the knowledge base.',
  other: 'Anything else: a question, an assumption or what-if, a request, something about another person or company, how a thing is set up now or will be (a state or a plan), or general talk.',
})
// Round l 8th pass (L149, flag EGDESK_MEMBRAIN_CHANGE_FACT, default off; model instruction only): 'we raised the server memory to 64GB' is a change of a listed thing's value, not a plan and not
// a plain fact. This kind says so; with it the value after the change is kept as the fact about that thing (same write as a fact). The decision model chooses.
export const FACT_KINDS_CHANGE = Object.freeze({
  fact: FACT_KINDS.fact,
  changed: 'The message says that a number or a setting (a size, an amount, a count, a version) of a listed thing, or of one of its parts, was changed to a new value. The value after the change is now the fact about that thing. Replacing one thing with another, or adding or removing a thing (for example "NAS instead of the MacBook", "a UPS was attached"), is not a value change: it is a change of how the thing is set up.',
  other: FACT_KINDS.other,
})
// L151 (same flag): measured, 'the server memory is now 64GB' split the target between the whole thing (회사 서버) and its part (RAM). One sentence more in the target question, only with the flag.
export const FACT_TARGET_MOST_SPECIFIC = ' If the message gives a changed value, choose the most specific listed thing that the value belongs to: a part the message names (memory, disk and the like), not the whole that contains it (a server and the like).'
export const MAX_FACT_TARGETS = 200
export const SAID_CHARS = 60

/** The listed things a fact may attach to: real targets (never description pages, facts or another Agent's records); things used in a snapshot come first.
 *  focus (L138): only the things used in a snapshot (when there is at least one; otherwise the full list, as before). */
export function factTargets(graph, { limit = MAX_FACT_TARGETS, focus = false } = {}) {
  const used = new Set((Array.isArray(graph?.occurrences) ? graph.occurrences : []).map(item => item?.conceptId))
  const pool = conceptPool(graph, { limit: 100000 })
  const first = pool.filter(item => used.has(item.id))
  if (focus && first.length) return first.slice(0, limit)
  return [...first, ...pool.filter(item => !used.has(item.id))].slice(0, limit)
}

/** Where a concept sits in the person's records: ['회사 서버 · 현재의 구성', ...] (snapshot labels, in graph order, at most MAX_FACT_PLACES). */
export function factPlacesOf(graph, conceptId) {
  const labels = new Map((Array.isArray(graph?.snapshots) ? graph.snapshots : []).map(item => [item?.snapshotId ?? item?.id, item?.label]))
  const places = []
  for (const occurrence of Array.isArray(graph?.occurrences) ? graph.occurrences : []) {
    if (occurrence?.conceptId !== conceptId) continue
    const text = FACT_TARGET_TEXT.placeOf(compactText(labels.get(occurrence.snapshotId) || occurrence.label || occurrence.subjectId || '', 60))
    if (text && !places.includes(text)) places.push(text)
  }
  return places.slice(0, MAX_FACT_PLACES)
}

const focusedDescription = (graph, nodes, item) => {
  const places = factPlacesOf(graph, item.id)
  return compactText([places.length ? FACT_TARGET_TEXT.usedIn(places) : '', nodes.get(item.id)?.summary || item.type || ''].filter(Boolean).join(' '), 200)
}

/**
 * planFact({ graph, message, client, thresholds?, timeoutMs?, signal? })
 * → { status: 'fact', fact: { conceptId, label }, receipt } | { status: 'none'|'uncertain'|'fallback'|'skipped', reason?, receipt? }
 */
export async function planFact({ graph, message, client, thresholds: overrides, timeoutMs, signal, recent = [], focus = false, changeFact = false } = {}) {
  if (!client) return { status: 'skipped', reason: 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  const earlier = cleanRecent(recent)
  const nodes = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).map(node => [node.id, node]))
  // L153: with the change-fact flag the candidates are the things of the person's own records (never the general concepts of the system layer), as with the L138 flag
  const focused = focus === true || changeFact === true
  const targets = factTargets(graph, { focus: focused })
  if (!targets.length) return { status: 'none', reason: 'no_target' }
  const options = uniqueOptions([...targets.map(item => ({ label: item.label, description: focused ? focusedDescription(graph, nodes, item) : compactText(nodes.get(item.id)?.summary || item.type || '', 120), item })),
    { label: FACT_NONE, description: focused ? FACT_NONE_FOCUSED : 'The message is about something none of the listed things is.', item: null }])
  const questions = [
    choiceQuestion('membrain_fact_kind', 'What does the message tell about a real thing of the person?' + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(changeFact === true ? { ...FACT_KINDS_CHANGE, ...(focused ? { fact: FACT_KINDS.fact + FACT_KIND_FACT_EXTRA } : {}) } : focused ? { ...FACT_KINDS, fact: FACT_KINDS.fact + FACT_KIND_FACT_EXTRA } : FACT_KINDS)),
    choiceQuestion('membrain_fact_target', `Which listed thing is the stated fact about? Choose "${FACT_NONE}" if it is about something else.${earlier.length ? ' If the Message names no thing itself, the thing it is about may be the one an earlier message of the person names.' : ''}${changeFact === true ? FACT_TARGET_MOST_SPECIFIC : ''}`, options),
  ]
  let result
  try { result = await client.decide({ input: decisionInput(message, earlier), questions, timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const kind = readChoice(result.answers, 'membrain_fact_kind', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.fact', usage: result.usage, kind: { value: kind.value, confidence: kind.confidence, state: kind.state } }
  if (kind.state !== 'accepted') return { status: 'uncertain', receipt }
  if (kind.value !== 'fact' && !(changeFact === true && kind.value === 'changed')) return { status: 'none', receipt }
  const pick = readChoice(result.answers, 'membrain_fact_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  receipt.target = { value: pick.value, confidence: pick.confidence, state: pick.state }
  if (pick.state !== 'accepted') return { status: 'uncertain', receipt }
  const chosen = options.find(item => item.value === pick.value)?.item ?? null
  if (!chosen) return { status: 'none', reason: 'no_listed_target', receipt }
  return { status: 'fact', fact: { conceptId: chosen.id, label: chosen.label }, receipt }
}

/** The confirmation sentence: the target's name and the person's own words, clipped. */
export const factConfirmText = ({ label, message }) => MEMBRAIN_FACT_TEXT.confirm(label, compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS))
