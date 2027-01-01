import { normalizeSubjectKey } from './egdesk-ontology-lint.mjs'
import { choiceQuestion, compactText, decisionThresholds, readChoice, tableOptions, uniqueOptions } from './egdesk-decision-questions.mjs'
import { RECENT_ONLY_THIS, cleanRecent, conceptPool, decisionInput, topicParticle } from './egdesk-membrain-create.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'
import { literalSpan } from './egdesk-\
membrain-dream-evidence.mjs'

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

// Round m (L169, flag EGDESK_MEMBRAIN_NEW_THING, default off; needs the facts flag; words not approved yet, collected here only): a fact whose target is none of the listed things is asked once more:
// is it about a thing that really exists in the person's own work (a company, a person, a piece of equipment, an account, a document), or general knowledge, someone else's thing or a what-if?
// A real thing is proposed as 'a new thing + the fact'. The target has no name before the engine writes it, so the lines name nothing and need no particle; the decision stays the model's.
export const MEMBRAIN_NEW_THING_TEXT = Object.freeze({
  confirm: said => `이 대화에서 말한 새 대상을 온톨로지에 만들고 이 사실을 붙여 기록할까요? "${said}"`,
  confirmPrev: said => `앞 답에서 말한 새 대상을 온톨로지에 만들고 이 내용을 붙여 기록할까요? "${said}"`,
  label: title => `${title} · 사실`,
  thingBody: name => `"${name}"${topicParticle(name)} 대화에서 말한 사실로 처음 기록한 대상입니다.`,
})
// Words of the flag EGDESK_MEMBRAIN_REMEMBER_PREV (round m, L169; not approved yet): the same fact lines when the content comes from the answer before.
export const MEMBRAIN_PREV_TEXT = Object.freeze({
  confirm: (title, said) => `"${title}"에 앞 답의 이 내용을 붙여 기록할까요? "${said}"`,
})
export const NEW_THING_QUESTION = 'Is the stated fact about a thing that really exists in the person\'s own work or life (their company\'s customer or supplier, a person they deal with, a piece of equipment, an account, a document, or a software project, app, service, server, database, or system they build or run), or is it general knowledge, a thing of someone else, or only a what-if? Judge the thing the fact is about, not the wording.'
export const NEW_THING_KINDS = Object.freeze({
  real: 'The fact is about one specific thing that exists in the person\'s own work or life: a company they deal with, a person, a piece of equipment, an account, a document, a software project, app, service, server, database, or system and the like.',
  other: 'The fact is general knowledge or about the world in general, about a thing of someone else that is no part of the person\'s own work, or it is an assumption or a what-if.',
})
// Round m (L200, flag EGDESK_MEMBRAIN_GUIDE, default off; needs the facts flag; words not approved yet, collected here only): a person also leaves a guideline (a rule, a way of working, a guide, background
// knowledge to keep or refer to from now on): "네 정리를 응대 매뉴얼로 기억해둬". Not a fact about a thing and not a one-off work instruction. It is kept under the guideline's own name
// (a listed thing of that name, else a new thing), content verbatim (or the answer before when the message points at it). Whether a message is a guideline or a one-off instruction is the decision model's reading only.
export const MEMBRAIN_GUIDE_TEXT = Object.freeze({
  confirm: said => `이 대화에서 남긴 지침을 온톨로지에 새 대상으로 만들어 기록할까요? "${said}"`,
  confirmPrev: said => `앞 답의 이 내용을 지침으로 온톨로지에 새 대상으로 만들어 기록할까요? "${said}"`,
  confirmAbout: (title, said) => `"${title}"에 이 지침을 붙여 기록할까요? "${said}"`,
  confirmAboutPrev: (title, said) => `"${title}"에 앞 답의 이 내용을 지침으로 붙여 기록할까요? "${said}"`,
  label: title => `${title} · 지침`,
  thingBody: name => `"${name}"${topicParticle(name)} 대화에서 남긴 지침으로 처음 기록한 대상입니다.`,
})
// L208: the guideline judgment no longer competes with the fact kind question (that question is byte-identical with the flag off). Only when the kind answer is 'other' (or under the threshold) one follow-up call asks this.
export const GUIDE_QUESTION = 'Does the message leave a guideline: a rule, a way of working, a guide, or background knowledge that the person wants to be kept and followed or consulted from now on (for example "remember this as the customer-support guideline", "learn this context")? Judge the person\'s intent, not the wording.'
export const GUIDE_KINDS = Object.freeze({
  guide: 'The message leaves a guideline that the person wants to be kept and followed or consulted from now on. It is not a fact about one thing, and it is not an instruction for one piece of work to do now.',
  other: 'It is not a guideline: a question, a one-off instruction for work to do now, a statement of fact, an assumption, or general talk.',
})
export const GUIDE_TARGET_NOTE = ' If the Message is a guideline, choose a listed thing only when it carries the same name as the guideline the Message names; otherwise choose the none choice.'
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
// Round m (L169b, flag EGDESK_MEMBRAIN_NEW_THING only; model instruction, words not approved yet): measured, a fact about a real thing that is NOT listed (a supplier company, a person, a piece of
// equipment, an account) went to 'other' because the 'fact' kind spoke of listed things only, so the new-thing question was never reached. With the flag the kind names the person's real things
// whether listed or not, and the 'other' kind is its pair. The target question then still says which listed thing (or none); a none target goes on to the new-thing question (L169). Off: unchanged.
export const NEW_THING_FACT_KINDS = Object.freeze({
  fact: 'The message states a lasting fact (a state, a result, a relation, a name, a value, number, amount, date or specification) as true about one real thing of the person\'s own work or life: a company they deal with, a person, a piece of equipment, an account, a document and the like. The thing may or may not be listed in the knowledge base.',
  other: 'Anything else: general knowledge about the world, something about a thing of someone else that is no part of the person\'s own work, an assumption or what-if, a question, a request or an instruction for work to do, how a thing is set up or composed now or will be (a state or a plan of its parts), or general talk.',
})
// Round y (O-29, P1-08): when changeFact is combined with state-change disambiguation (newThing+changeFact or the
// partial-step/complete-check auto flow), 'changed' also covers physical location, placement, and operating-state
// updates, 'other' limits its exclusion to component/composition/plan changes (so location/state updates are not
// pulled into 'other'), and target instructions distinguish a moved/updated subject from its destination.
// Model-facing English only; off paths stay byte-identical.
export const FACT_KINDS_STATE_CHANGE_LISTED = Object.freeze({
  changed: 'The message says that a value, setting, physical location, placement, or state (such as a size, amount, count, version, place, or status) of a listed thing, or of one of its parts, was changed or updated (for example "raised memory to 64GB", "moved the server to the 2nd floor rack"). The new value, location, or state is now the fact about that thing. Replacing one component with another, or adding or removing a component (for example "NAS instead of the MacBook", "a UPS was attached"), is not this kind: it is a change of composition.',
  other: 'Anything else: a question, an assumption or what-if, a request, something about another person or company, replacing, adding, or removing components of a thing or describing a full composition or plan of its parts (not a location, status, or value update), or general talk.',
})
export const FACT_KINDS_STATE_CHANGE_NEW = Object.freeze({
  changed: 'The message says that a value, setting, physical location, placement, or state (such as a size, amount, count, version, place, or status) of a real thing of the person (whether listed or not), or of one of its parts, was changed or updated (for example "raised memory to 64GB", "moved the server to the 2nd floor rack"). The new value, location, or state is now the fact about that thing. Replacing one component with another, or adding or removing a component (for example "NAS instead of the MacBook", "a UPS was attached"), is not this kind: it is a change of composition.',
  other: 'Anything else: general knowledge about the world, something about a thing of someone else that is no part of the person\'s own work, an assumption or what-if, a question, a request or an instruction for work to do, replacing, adding, or removing components of a thing or describing a full composition or plan of its parts (not a location, status, or value update), or general talk.',
})
export const FACT_TARGET_STATE_SUBJECT = ' However, when the message moves a thing or changes the thing\'s own physical location, placement, or status rather than a part\'s value, choose that thing itself (the subject, for example the server), not the destination or place it was moved to.'
// Round z (Z-MB-FACT-fix / Z-MB2-fix / Z-MB-DEV-ENTITY-fix / Z-MB-POSSESSIVE-SUB-fix): non-numeric lasting facts
// (technical configuration, runtime behavior, build or assembly rule, operating schedule or cadence, policy or rule,
// owner, responsible team or department, affiliation, role, or relation) including software projects, apps, services,
// servers, databases, or systems of the person's work, and corrections/updates to them are facts too.
// Model-facing English only; off/non-broadFact paths keep FACT_KINDS, FACT_KINDS_CHANGE, NEW_THING_FACT_KINDS, target, and multi-thing prompts byte-identical.
export const FACT_KIND_FACT_BROAD = ' This also includes lasting non-numeric facts about a real thing of the person\'s work (including a software project, app, service, server, database, or system) such as a technical configuration, runtime behavior, build or assembly rule, operating schedule or cadence, policy or rule, owner, responsible team or department, affiliation, role, or relation.'
export const FACT_KIND_CHANGED_BROAD = ' This also includes changing or correcting a technical configuration, runtime behavior, build or assembly rule, operating schedule or cadence, policy or rule, owner, responsible team or department, affiliation, role, or relation of a real thing of the person\'s work (including a software project, app, service, server, database, or system).'
export const FACT_KIND_OTHER_BROAD_LISTED = 'Anything else: a question, an assumption or what-if, a request, something about another person or company, replacing, adding, or removing components of a thing or describing a full composition or plan of its parts (not a lasting fact, technical configuration, runtime behavior, build or assembly rule, operating schedule, rule, owner, responsible team or department, role, relation, location, status, or value update), or general talk.'
export const FACT_KIND_OTHER_BROAD_NEW = 'Anything else: general knowledge about the world, something about a thing of someone else that is no part of the person\'s own work, an assumption or what-if, a question, a request or an instruction for work to do, replacing, adding, or removing components of a thing or describing a full composition or plan of its parts (not a lasting fact, technical configuration, runtime behavior, build or assembly rule, operating schedule, rule, owner, responsible team or department, role, relation, location, status, or value update), or general talk.'
export const FACT_TARGET_BROAD_RELATION = ` When the message states an ownership, operating, responsibility, role, or relation fact about a thing (for example "X's responsible department, operating team, owner, or person in charge is Y"), the target is the subject thing or system X itself, not the assigned team, department, person, or organization Y: if X is listed, choose X (for example the server), not "${FACT_NONE}" merely because Y is unlisted. Likewise, when the message explicitly frames an unlisted database, component, subsystem, or service as belonging to a listed subject (for example "X's database Y" / "X의 Y" / "the Y of X"), the target is the listed owner subject X itself (not "${FACT_NONE}"). Conversely, choose "${FACT_NONE}" only when the standalone top-level subject itself is an unlisted distinct specific software project, app, service, server, database, or system that is not presented as part of a listed subject (even if a generic or different server or system is listed).`
export const FACT_NONE_BROAD_RELATION = ' Do not choose this when the subject thing or system is listed and only its responsible department, operating team, owner, or person in charge is unlisted, or when an unlisted database, component, subsystem, or service is explicitly framed as belonging to a listed subject (for example "X\'s database Y" / "X의 Y" / "the Y of X"). Choose this only when the standalone top-level subject itself is an unlisted distinct specific project, app, service, server, database, or system that is not among the listed things and is not presented as part of a listed subject.'
export const MULTI_THING_BROAD_RELATION = ' A single ownership, operating, responsibility, role, or relation fact about one thing (for example "X\'s responsible department, operating team, owner, or person in charge is Y") is a fact about one single thing X (count one, not two): the assigned team, department, person, or organization Y is an attribute of X, not a separate second target. Likewise, when a message states a fact about an unlisted database, component, subsystem, or service explicitly framed as belonging to one listed subject (for example "X\'s database Y" / "X의 Y" / "the Y of X"), it is a fact about one single subject X (count one, not two).'
export const MULTI_THING_ONE_BROAD_RELATION = ' This includes a single ownership, operating, responsibility, role, or relation fact about one subject thing (such as stating X\'s responsible department, operating team, owner, or role is Y): Y is not a separate second target.'
// Round m (L215, flag EGDESK_MEMBRAIN_RESEARCH, default off; needs the facts flag and EGDESK_MEMBRAIN_NEW_THING; words not approved yet, collected here only): what a person found out or was told for work about another
// company or the market (a candidate supplier's products, certifications, organisation; market conditions) is a thing of the person's work too. Only the descriptions change (the question names, choice values and the flow stay):
// the fact kind gets one more sentence, 'real' names researched things, 'other' narrows to general knowledge with no bearing on the person's work. Off: byte-identical. Model instruction only.
export const RESEARCH_SCOPE = ' This includes concrete information the person researched or was told for their work about a company they may deal with, a candidate company or the market: its products, certifications, organisation, prices or conditions.'
export const NEW_THING_KINDS_RESEARCH = Object.freeze({
  real: NEW_THING_KINDS.real + RESEARCH_SCOPE,
  other: 'The fact is general common knowledge or about the world in general that has no bearing on the person\'s work, or it is an assumption or a what-if.',
})
// Round m (L182, flag EGDESK_MEMBRAIN_MULTI_THING, default off; needs EGDESK_MEMBRAIN_NEW_THING; words not approved yet, collected here only): people teach several things in one message ("A사, B사, C사는 모두 방문했어").
// With the flag the fact kind request carries one more question: how many real things does the message state a fact about (one, two, three, four or more)? Two or more, sure, is proposed as ONE
// 'several new things + the facts' proposal. The count is shown as a number ('4개 이상' for the open-ended choice). The engine then names the things (at most MAX_MULTI_THINGS) and one fact line each.
export const MAX_MULTI_THINGS = 6
// 을/를 by the last syllable's final consonant ('3개' → 를, '4개 이상' → 을)
const objectParticle = word => { const text = String(word ?? '').normalize('NFC').trim(); const code = text.charCodeAt(text.length - 1); return code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0 ? '을' : '를' }
export const MULTI_THING_TEXT = Object.freeze({
  count: (n, plus) => `${n}개${plus ? ' 이상' : ''}`,
  confirm: (count, said) => `이 대화에서 말한 새 대상 ${count}${objectParticle(count)} 온톨로지에 만들고 각각에 사실을 붙여 기록할까요? 이미 있는 이름은 그 대상에 붙입니다. "${said}"`,
  confirmPrev: (count, said) => `앞 답에서 말한 새 대상 ${count}${objectParticle(count)} 온톨로지에 만들고 각각에 내용을 붙여 기록할까요? 이미 있는 이름은 그 대상에 붙입니다. "${said}"`,
  // L204: the names are only known when the engine writes them (after the confirmation), so the real numbers are shown in the result line
  done: (created, attached) => `반영했습니다 (새로 만든 대상 ${created}개, 이미 있는 대상에 붙인 것 ${attached}개)`,
})
export const MULTI_THING_QUESTION = 'How many different real things does the message state a fact about (a company, a person, a piece of equipment, an account, a document, a software project, app, service, server, database, or system)? Count the things the fact is about, not the sentences. A list of names that share one statement counts each name.'
export const MULTI_THING_KINDS = Object.freeze({
  one: 'The message states its fact about one single thing (or none).',
  two: 'The message states a fact about exactly two different things.',
  three: 'The message states a fact about exactly three different things.',
  many: 'The message states a fact about four or more different things.',
})
export const MULTI_THING_COUNTS = Object.freeze({ one: 1, two: 2, three: 3, many: 4 })
export const MAX_FACT_TARGETS = 200
export const SAID_CHARS = 60

/** The listed things a fact may attach to: real targets (never description pages, facts or another Agent's records); things used in a snapshot come first.
 *  focus (L138): only the things used in a snapshot (when there is at least one; otherwise the full list, as before). */
export function factTargets(graph, { limit = MAX_FACT_TARGETS, focus = false, agentProfileId = null } = {}) {
  const used = new Set((Array.isArray(graph?.occurrences) ? graph.occurrences : []).map(item => item?.conceptId))
  // focus: a thing the person already recorded a fact about (e.g. one made by EGDESK_MEMBRAIN_NEW_THING) is part of their records too, though no
  // snapshot uses it; without it a later fact about the same thing could never attach to it (found in the real window, round m)
  const recorded = focus ? new Set((Array.isArray(graph?.edges) ? graph.edges : []).filter(edge => (edge?.type ?? edge?.kind) === 'fact').map(edge => edge?.to ?? edge?.target)) : new Set()
  const pool = conceptPool(graph, { limit: 100000, agentProfileId })
  const first = pool.filter(item => used.has(item.id) || recorded.has(item.id))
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

const focusedDescription = (graph, nodes, item, { stateChange = false } = {}) => {
  const places = factPlacesOf(graph, item.id)
  const isSubject = stateChange && (Array.isArray(graph?.occurrences) ? graph.occurrences : []).some(occ => occ?.conceptId === item.id && occ.parentRef == null)
  return compactText([isSubject ? 'Subject.' : '', places.length ? FACT_TARGET_TEXT.usedIn(places) : '', nodes.get(item.id)?.summary || item.type || ''].filter(Boolean).join(' '), 200)
}

/**
 * planFact({ graph, message, client, thresholds?, timeoutMs?, signal? })
 * → { status: 'fact', fact: { conceptId, label }, receipt } | { status: 'none'|'uncertain'|'fallback'|'skipped', reason?, receipt? }
 */
// Round m (L183, flag EGDESK_MEMBRAIN_FACT_RECENT, default off; fact judgment only): the last 2 earlier messages of the person (300 characters each, secrets masked) are shown so a pointing word
// (this, this company, these) can be resolved; they are never the fact to record. Plan and create judgments are not touched by this flag. Model-facing instruction text (not shown to people).
export const FACT_RECENT_MAX = 2
export const FACT_RECENT_CHARS = 300
export const FACT_RECENT_HEADING = 'Earlier messages of the person in this conversation (use them only to know what a pointing word in the Message such as "this", "this company" or "these" refers to; do not record a fact stated in them as the fact of this Message; oldest first):'
const sliceSurrogateSafe = (text, max) => {
  if (text.length <= max) return text
  let end = max
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1), next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return text.slice(0, end)
}
export function cleanFactRecent(recent) {
  if (!Array.isArray(recent)) return []
  return recent.filter(item => typeof item === 'string' && item.trim()).map(item => sliceSurrogateSafe(maskSecrets(item).replace(/\0/g, '').trim(), FACT_RECENT_CHARS)).filter(Boolean).slice(-FACT_RECENT_MAX)
}
// Round m (L216, only with the split and FACT_RECENT flags): a sentence piece is judged with its whole message (context only) before the earlier messages. Model-facing instruction text (not shown to people).
export const FACT_WHOLE_HEADING = 'The whole message of the person that the Message above is one sentence of (use it only to know what the Message is about; the Message alone is what to judge):'
export const cleanFactWhole = whole => typeof whole === 'string' ? sliceSurrogateSafe(maskSecrets(whole).replace(/\0/g, '').trim(), 500) : ''
export const factRecentInput = (message, earlier, whole = '') => `Message:\n${String(message || '').trim()}` + (whole ? `\n\n${FACT_WHOLE_HEADING}\n${whole}` : '') + (earlier.length ? `\n\n${FACT_RECENT_HEADING}\n${earlier.map(item => `- ${item}`).join('\n')}` : '')
function resolveFactKind(answers, { changeFact = false, stateChange = false, broadFact = false, thresholds }) {
  const kind = readChoice(answers, 'membrain_fact_kind', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  if (kind.state === 'accepted' || !changeFact || !(stateChange || broadFact)) return kind
  const raw = answers?.membrain_fact_kind
  if (raw?.type !== 'choice' || !['fact', 'changed'].includes(raw.choice) || !Array.isArray(raw.probabilities)) return kind
  const probOf = name => {
    const row = raw.probabilities.find(item => item?.value === name)
    return typeof row?.probability === 'number' && Number.isFinite(row.probability) && row.probability >= 0 ? row.probability : 0
  }
  const pFact = probOf('fact')
  const pChanged = probOf('changed')
  if (!(pFact > 0 && pChanged > 0)) return kind
  const combined = Math.min(1, pFact + pChanged)
  const pOther = Math.max(probOf('other'), Math.max(0, 1 - combined))
  const margin = Math.max(0, combined - pOther)
  if (combined < thresholds.choice || margin < thresholds.margin) return kind
  return { ...kind, state: 'accepted', value: pChanged >= pFact ? 'changed' : 'fact', confidence: combined, margin }
}

export async function planFact({ graph, message, client, thresholds: overrides, timeoutMs, signal, recent = [], focus = false, changeFact = false, stateChange = false, broadFact = false, newThing = false, factRecent = false, multiThing = false, guide = false, whole = '', research = false, agentProfileId = null } = {}) {
  if (!client) return { status: 'skipped', reason: 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  const earlier = factRecent === true ? cleanFactRecent(recent) : cleanRecent(recent)
  const wholeText = factRecent === true ? cleanFactWhole(whole) : ''
  const inputOf = text => (factRecent === true ? factRecentInput(text, earlier, wholeText) : decisionInput(text, earlier))
  const nodes = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).map(node => [node.id, node]))
  // L153: with the change-fact flag the candidates are the things of the person's own records (never the general concepts of the system layer), as with the L138 flag
  const focused = focus === true || changeFact === true
  const stateChangeOn = changeFact === true && (stateChange === true || newThing === true)
  const broadFactOn = broadFact === true
  const targets = factTargets(graph, { focus: focused, agentProfileId })
  // L169 (flag EGDESK_MEMBRAIN_NEW_THING): with nothing listed, the kind is still asked (a fact about a new thing); without the flag nothing changes
  if (!targets.length && newThing !== true && guide !== true) return { status: 'none', reason: 'no_target' }
  const options = !targets.length ? null : uniqueOptions([...targets.map(item => ({ label: item.label, description: focused ? focusedDescription(graph, nodes, item, { stateChange: stateChangeOn }) : compactText(nodes.get(item.id)?.summary || item.type || '', 120), item })),
    { label: FACT_NONE, description: focused ? FACT_NONE_FOCUSED : 'The message is about something none of the listed things is.', item: null }])
  const factTargetOptions = !options || !broadFactOn ? options : options.map(opt => (opt.item === null ? { ...opt, description: opt.description + FACT_NONE_BROAD_RELATION } : opt))
  const multiOn = newThing === true && multiThing === true
  const researchOn = newThing === true && research === true
  const baseFact = (focused ? FACT_KINDS.fact + FACT_KIND_FACT_EXTRA : FACT_KINDS.fact) + (broadFactOn ? FACT_KIND_FACT_BROAD : '')
  const baseNewFact = (researchOn ? NEW_THING_FACT_KINDS.fact + RESEARCH_SCOPE : NEW_THING_FACT_KINDS.fact) + (broadFactOn ? FACT_KIND_FACT_BROAD : '')
  const kindTable = newThing === true
    ? (changeFact === true
        ? { fact: baseNewFact, changed: FACT_KINDS_STATE_CHANGE_NEW.changed + (broadFactOn ? FACT_KIND_CHANGED_BROAD : ''), other: broadFactOn ? FACT_KIND_OTHER_BROAD_NEW : FACT_KINDS_STATE_CHANGE_NEW.other }
        : researchOn || broadFactOn ? { ...NEW_THING_FACT_KINDS, fact: baseNewFact, ...(broadFactOn ? { other: FACT_KIND_OTHER_BROAD_NEW } : {}) } : NEW_THING_FACT_KINDS)
    : changeFact === true
      ? (stateChangeOn
          ? { fact: baseFact, changed: FACT_KINDS_STATE_CHANGE_LISTED.changed + (broadFactOn ? FACT_KIND_CHANGED_BROAD : ''), other: broadFactOn ? FACT_KIND_OTHER_BROAD_LISTED : FACT_KINDS_STATE_CHANGE_LISTED.other }
          : broadFactOn
            ? { fact: baseFact, changed: FACT_KINDS_CHANGE.changed + FACT_KIND_CHANGED_BROAD, other: FACT_KIND_OTHER_BROAD_LISTED }
            : { ...FACT_KINDS_CHANGE, ...(focused ? { fact: FACT_KINDS.fact + FACT_KIND_FACT_EXTRA } : {}) })
      : broadFactOn
        ? { fact: baseFact, other: FACT_KIND_OTHER_BROAD_LISTED }
        : focused ? { ...FACT_KINDS, fact: FACT_KINDS.fact + FACT_KIND_FACT_EXTRA } : FACT_KINDS
  const multiKinds = broadFactOn ? { ...MULTI_THING_KINDS, one: MULTI_THING_KINDS.one + MULTI_THING_ONE_BROAD_RELATION } : MULTI_THING_KINDS
  const questions = [
    choiceQuestion('membrain_fact_kind', 'What does the message tell about a real thing of the person?' + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(kindTable)),
    ...(!factTargetOptions ? [] : [choiceQuestion('membrain_fact_target', `Which listed thing is the stated fact about? Choose "${FACT_NONE}" if it is about something else.${earlier.length ? ' If the Message names no thing itself, the thing it is about may be the one an earlier message of the person names.' : ''}${focused ? FACT_TARGET_MOST_SPECIFIC : ''}${stateChangeOn ? FACT_TARGET_STATE_SUBJECT : ''}${broadFactOn ? FACT_TARGET_BROAD_RELATION : ''}`, factTargetOptions)]),
    ...(multiOn ? [choiceQuestion('membrain_fact_things', MULTI_THING_QUESTION + (broadFactOn ? MULTI_THING_BROAD_RELATION : '') + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(multiKinds))] : []),
  ]
  let result
  try { result = await client.decide({ input: inputOf(message), questions, timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const kind = resolveFactKind(result.answers, { changeFact, stateChange: stateChangeOn, broadFact: broadFactOn, thresholds })
  const receipt = { useCase: 'membrain.fact', usage: result.usage, kind: { value: kind.value, confidence: kind.confidence, state: kind.state } }
  // L208: the kind answer is 'other' (or under the threshold): one follow-up call asks whether it is a guideline (same message), plus the target when things are listed
  let isGuide = false, guideResult = null
  if (guide === true && (kind.state !== 'accepted' || kind.value === 'other')) {
    const guideQuestions = [choiceQuestion('membrain_guide', GUIDE_QUESTION + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(GUIDE_KINDS)),
      ...(!options ? [] : [choiceQuestion('membrain_guide_target', `Which listed thing carries the same name as the guideline the Message names? Choose "${FACT_NONE}" if none does.${GUIDE_TARGET_NOTE}`, options)])]
    try { guideResult = await client.decide({ input: inputOf(message), questions: guideQuestions, timeoutMs, signal }) }
    catch { receipt.guide = { state: 'unreachable' }; return { status: 'fallback', reason: 'unreachable', receipt } }
    const g = readChoice(guideResult.answers, 'membrain_guide', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.guide = { usage: guideResult.usage, value: g.value, confidence: g.confidence, state: g.state }
    if (g.state === 'accepted' && g.value === 'guide') isGuide = true
  }
  if (!isGuide && kind.state !== 'accepted') return { status: 'uncertain', receipt }
  if (kind.value !== 'fact' && !isGuide && !(changeFact === true && kind.value === 'changed')) return { status: 'none', receipt }
  // L182: the kind is sure and the message is about two or more real things: one 'several new things + the facts' proposal (the target question is not needed)
  if (multiOn && !isGuide && kind.value === 'fact') {
    const things = readChoice(result.answers, 'membrain_fact_things', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.things = { value: things.value, confidence: things.confidence, state: things.state }
    if (things.state === 'accepted' && MULTI_THING_COUNTS[things.value] >= 2) return { status: 'new_facts', count: MULTI_THING_COUNTS[things.value], plus: things.value === 'many', receipt }
  }
  let chosen = null
  if (options) {
    const pick = isGuide ? readChoice(guideResult.answers, 'membrain_guide_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin }) : readChoice(result.answers, 'membrain_fact_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.target = { value: pick.value, confidence: pick.confidence, state: pick.state }
    if (pick.state !== 'accepted') return { status: 'uncertain', receipt }
    chosen = options.find(item => item.value === pick.value)?.item ?? null
  }
  // L200: a guideline with no listed thing of its name is a new thing (also without the new-thing flag; no 'real thing' question: a guideline is not a thing of the world)
  if (!chosen && isGuide) return { status: 'new_fact', guide: true, receipt }
  if (!chosen) {
    if (newThing !== true) return { status: 'none', reason: 'no_listed_target', receipt }
    // L169: the kind is sure and the target is none of the listed things: is it a real thing of the person's own work? One more decision call.
    let asked
    try { asked = await client.decide({ input: inputOf(message), questions: [choiceQuestion('membrain_fact_new_thing', NEW_THING_QUESTION + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(researchOn ? NEW_THING_KINDS_RESEARCH : NEW_THING_KINDS))], timeoutMs, signal }) }
    catch { receipt.newThing = { state: 'unreachable' }; return { status: 'fallback', reason: 'unreachable', receipt } }
    const real = readChoice(asked.answers, 'membrain_fact_new_thing', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.newThing = { usage: asked.usage, value: real.value, confidence: real.confidence, state: real.state }
    if (real.state !== 'accepted') return { status: 'uncertain', receipt }
    if (real.value !== 'real') return { status: 'none', reason: 'not_a_real_thing', receipt }
    return { status: 'new_fact', receipt }
  }
  return { status: 'fact', fact: { conceptId: chosen.id, label: chosen.label }, ...(isGuide ? { guide: true } : {}), receipt }
}

/** The confirmation sentence: the target's name and the person's own words, clipped. */
export const factConfirmText = ({ label, message }) => MEMBRAIN_FACT_TEXT.confirm(label, compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS))

/** The confirmation sentence of 'a new thing + the fact' (fromAnswer: the content is the answer before). */
export const newFactConfirmText = ({ message, fromAnswer = false }) => {
  const said = compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS)
  return fromAnswer ? MEMBRAIN_NEW_THING_TEXT.confirmPrev(said) : MEMBRAIN_NEW_THING_TEXT.confirm(said)
}
/** The confirmation sentence of a guideline (L200): about a listed thing (label) or as a new thing; fromAnswer: the content is the answer before. */
export const guideConfirmText = ({ label = null, message, fromAnswer = false }) => {
  const said = compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS)
  if (label) return fromAnswer ? MEMBRAIN_GUIDE_TEXT.confirmAboutPrev(label, said) : MEMBRAIN_GUIDE_TEXT.confirmAbout(label, said)
  return fromAnswer ? MEMBRAIN_GUIDE_TEXT.confirmPrev(said) : MEMBRAIN_GUIDE_TEXT.confirm(said)
}
/** The confirmation sentence of 'several new things + the facts': the count as a number. */
export const multiFactConfirmText = ({ message, count, plus = false, fromAnswer = false }) => {
  const said = compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS)
  const shown = MULTI_THING_TEXT.count(count, plus)
  return fromAnswer ? MULTI_THING_TEXT.confirmPrev(shown, said) : MULTI_THING_TEXT.confirm(shown, said)
}
/** A fact line whose content came from the answer before. */
export const prevFactConfirmText = ({ label, message }) => MEMBRAIN_PREV_TEXT.confirm(label, compactText(String(message ?? '').replace(/\s+/g, ' ').trim(), SAID_CHARS))

// Round m (L169, flag EGDESK_MEMBRAIN_REMEMBER_PREV, default off; needs the facts or create flag): "그렇게 알아둬" / "네 생각을 기록해둬" point at the answer before. One decision call: does the message ask to
// remember what the assistant just said (the content is in that answer, not in the message)? Names start with 'membrain_remember' (egdesk-decision-provider-fallback.mjs rests them with the fact memo).
export const PREV_MAX_CHARS = 1500
// L193: the first measurement (76 turns) showed the old wording too narrow ("the Message carries no content of its own": a message that also says what the thing is, e.g. its purpose, got prev 0.62 / 0.68 = uncertain), and,
// when it did say prev (0.97), the fact / statement judgments read only the answer's tail and no longer the person's words, so they said other. Now the question allows a message with some words of its own, and the judgments
// read the message AND the answer together (REMEMBER_PREV_HEADING). What the thing is stays the decision model's reading; nothing here looks at words.
export const REMEMBER_PREV_QUESTION = 'Does the Message point at what the assistant said just before and ask to remember, note, learn or record it, in whole or in part, so that something to keep is in the assistant\'s previous answer?'
export const REMEMBER_PREV_KINDS = Object.freeze({
  prev: 'The Message asks to remember, note, learn or record "that", "it", "this", "your idea" or the like, and what is meant is, wholly or partly, in the assistant\'s previous answer. The Message may also say in its own words what the thing is or what it is for; that does not make it other.',
  other: 'The Message does not point at the previous answer: it states its own content only, asks a question, gives an instruction for something else, or asks for something other than remembering.',
})
export const REMEMBER_PREV_HEADING = 'The assistant\'s previous answer, which the Message points at (what the Message asks to keep may be in it; judge the Message together with this answer):'
/** The text the fact / statement judgments read when the Message points at the answer before: the person's words first, then the answer (already masked and clipped by cleanPrev). */
export const withPreviousAnswer = (message, previous) => (previous ? `${String(message ?? '').trim()}\n\n${REMEMBER_PREV_HEADING}\n${previous}` : String(message ?? ''))
/** The assistant's previous answer as the content source: masked, one string, at most PREV_MAX_CHARS; '' when there is none. */
export const cleanPrev = text => (typeof text === 'string' ? sliceSurrogateSafe(maskSecrets(text).replace(/\0/g, '').trim(), PREV_MAX_CHARS) : '')
/**
 * askRememberPrev({ message, prev, client, thresholds?, timeoutMs?, signal? }) → { status: 'prev'|'other'|'uncertain'|'fallback'|'skipped', receipt? }
 * The question is whether the Message points at the previous answer (shown in full, up to PREV_MAX_CHARS).
 */
export async function askRememberPrev({ message, prev, client, thresholds: overrides, timeoutMs, signal } = {}) {
  const source = cleanPrev(prev)
  if (!client || !source) return { status: 'skipped', reason: client ? 'no_previous_answer' : 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: `Message:\n${String(message || '').trim()}\n\nThe assistant's previous answer:\n${source}`, questions: [choiceQuestion('membrain_remember_prev', REMEMBER_PREV_QUESTION, tableOptions(REMEMBER_PREV_KINDS))], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const read = readChoice(result.answers, 'membrain_remember_prev', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.remember_prev', usage: result.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  return { status: read.value === 'prev' ? 'prev' : 'other', receipt }
}

/** The engine's one-off prompt that names the new thing a fact is about (reply: one short line). */
export function newThingNamePrompt({ message, maxChars = 40 }) {
  return [
    'You maintain a knowledge base for EG-Desk. The person told a fact about a real thing of theirs that is not in the knowledge base yet.',
    `Reply with only the short name of the thing the fact is about (a company, a person, a piece of equipment, an account, a document, a software project, app, service, server, database, or system): one line, 1 to ${maxChars} characters, in the language of the person's words. No quotes, no code, no explanation.`,
    '', `[the fact]\n${String(message).slice(0, 2000)}`,
  ].join('\n')
}

/** The engine's one-off prompt that names the guideline (L200; reply: one short line): the name the message gives, else a short name for it. */
export function guideNamePrompt({ message, maxChars = 40 }) {
  return [
    'You maintain a knowledge base for EG-Desk. The person left a guideline (a rule, a way of working, a guide or background knowledge to keep) that is not in the knowledge base yet.',
    `Reply with only the name of the guideline: the name the person gives it (for example "customer-support guideline") if there is one, otherwise a short name that says what it is for. One line, 1 to ${maxChars} characters, in the language of the person's words. No quotes, no code, no explanation.`,
    '', `[the guideline]\n${String(message).slice(0, 2000)}`,
  ].join('\n')
}

/** The engine's one-off prompt for 'several things + the facts' (reply: one JSON object). count is the decision model's count (a hint, not a rule). */
// Round m (L185, needs EGDESK_MEMBRAIN_MULTI_THING and EGDESK_MEMBRAIN_FACT_RECENT; words not approved yet, collected here only): "그리고 이 업체들은 모두 방문했고" points at the things earlier messages named. The writing
// instruction then also shows the earlier messages and the names of the person's recorded things, only to resolve the pointing word.
export const MAX_MULTI_KNOWN = 20
export const MULTI_RECENT_RULE = 'The message may point at things named before ("these companies", "all of them"). Use the earlier messages and the list of known things below only to resolve such a pointing word. Every "name" must be a name that really appears in the message, in an earlier message or in the list; never invent a name. When a name equals a name in the list, write it exactly as in the list.'
export const MULTI_RECENT_HEADING = 'Earlier messages of the person in this conversation (oldest first):'
export const MULTI_KNOWN_HEADING = 'Known things of the person (names only):'
/** The names of the things that already carry a fact (the person's recorded things), at most MAX_MULTI_KNOWN. */
export function recordedFactNames(graph, { limit = MAX_MULTI_KNOWN, agentProfileId = null } = {}) {
  const recorded = new Set((Array.isArray(graph?.edges) ? graph.edges : []).filter(edge => (edge?.type ?? edge?.kind) === 'fact').map(edge => edge?.to ?? edge?.target))
  const names = []
  for (const item of conceptPool(graph, { limit: 100000, agentProfileId })) { if (recorded.has(item.id) && item.label && !names.includes(item.label)) names.push(item.label); if (names.length >= limit) break }
  return names
}
export function multiThingPrompt({ message, count, maxChars = 40, max = MAX_MULTI_THINGS, earlier = [], known = [] }) {
  const context = earlier.length || known.length
  return [
    'You maintain a knowledge base for EG-Desk. The person told facts about several real things of theirs (companies, people, equipment, accounts, documents, software projects, apps, services, servers, databases, systems) in one message.',
    `Number of things the person's message is about: ${count}.`,
    `Reply with only one JSON object: {"things":[{"name":"...","fact":"..."}]}. One entry per different thing the message states a fact about, at most ${max}, in the order of the message. "name" is the short name of the thing, 1 to ${maxChars} characters, in the language of the person's words; the same thing is never listed twice. "fact" is one line, in the language of the person's words, that says what the message states about that thing (stay with the person's words; add nothing). No code fence, no explanation.`,
    ...(context ? ['', MULTI_RECENT_RULE] : []),
    ...(earlier.length ? ['', `${MULTI_RECENT_HEADING}\n${earlier.map(item => `- ${item}`).join('\n')}`] : []),
    ...(known.length ? ['', `${MULTI_KNOWN_HEADING}\n${known.map(item => `- ${item}`).join('\n')}`] : []),
    '', `[the message]\n${String(message).slice(0, 2000)}`,
  ].join('\n')
}

/** Reads the engine's reply of multiThingPrompt: { things: [{ name, fact }] } (names and facts checked by the caller's checkName) | { reason }. */
export function readMultiThings(raw, { checkName, maxFact = 300, max = MAX_MULTI_THINGS } = {}) {
  if (typeof raw !== 'string') return { reason: 'engine_no_text' }
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const from = text.indexOf('{'), to = text.lastIndexOf('}')
  let parsed
  try { parsed = JSON.parse(text.slice(from, to + 1)) } catch { return { reason: 'engine_bad_json' } }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.things)) return { reason: 'engine_bad_json' }
  const things = [], seen = new Set()
  for (const item of parsed.things) {
    if (things.length >= max) break
    if (!item || typeof item.name !== 'string' || typeof item.fact !== 'string') continue
    const name = checkName(item.name)?.name
    const fact = item.fact.replace(/\s+/g, ' ').trim()
    if (!name || !fact || fact.length > maxFact || fact.includes('```')) continue
    const dedupeKey = normalizeSubjectKey(name) || name.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey); things.push({ name, fact })
  }
  return things.length ? { things } : { reason: 'engine_no_things' }
}

// Flag EGDESK_MEMBRAIN_FACT_SPLIT (default off): model-normalized displayFact separated from verbatim provenance quote.
// The host validates structural bounds on displayFact and literalSpan on quote only; it never strips phrases by keyword or regex.
export const MAX_DISPLAY_FACT_CHARS = 300
const DISPLAY_FACT_CTRL_RE = /[\x00-\x1f\x7f\u2028\u2029]/

export function validateDisplayFact(raw, { maxChars = MAX_DISPLAY_FACT_CHARS } = {}) {
  if (typeof raw !== 'string' || DISPLAY_FACT_CTRL_RE.test(raw)) return null
  const clean = raw.trim()
  if (!clean || clean.length > maxChars || clean.includes('```')) return null
  if ((clean.startsWith('{') && clean.endsWith('}')) || (clean.startsWith('[') && clean.endsWith(']'))) return null
  return clean
}

/** One-off prompt for EGDESK_MEMBRAIN_FACT_SPLIT: asks the model to separate a clean factual proposition from its verbatim quote. */
export function factStatementPrompt({ message, targetLabel = '', maxChars = MAX_DISPLAY_FACT_CHARS } = {}) {
  const target = typeof targetLabel === 'string' && targetLabel.trim() ? targetLabel.trim().slice(0, 120) : ''
  return [
    'You maintain a knowledge base for EG-Desk. Separate the factual proposition the person stated from their verbatim supporting quote.',
    `Reply with only one JSON object: {"displayFact":"...","quote":"..."}.`,
    `"displayFact" is one concise, single-line factual statement of 1 to ${maxChars} characters in the language of the person's words, stating only the factual information without conversational directives or filler, and adding nothing unsupported.`,
    '"quote" is an exact, verbatim continuous substring copied from the person\'s message that supports the fact.',
    'No code fence, no explanation.',
    ...(target ? ['', `[target]\n${target}`] : []),
    '', `[the message]\n${String(message ?? '').slice(0, 2000)}`,
  ].join('\n')
}

/** Reads and validates the factStatementPrompt JSON: structural bounds on displayFact, strict literalSpan on quote. */
export function readFactStatement(raw, { message, maxChars = MAX_DISPLAY_FACT_CHARS } = {}) {
  if (typeof raw !== 'string') return { reason: 'engine_no_text' }
  const text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const from = text.indexOf('{'), to = text.lastIndexOf('}')
  if (from < 0 || to < from) return { reason: 'engine_bad_json' }
  let parsed
  try { parsed = JSON.parse(text.slice(from, to + 1)) } catch { return { reason: 'engine_bad_json' } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { reason: 'engine_bad_json' }
  const displayFact = validateDisplayFact(parsed.displayFact, { maxChars })
  if (!displayFact) return { reason: 'invalid_display_fact' }
  const evidenceSpan = literalSpan(String(message ?? ''), parsed.quote)
  if (!evidenceSpan) return { reason: 'unquoted_fact' }
  return { displayFact, evidenceSpan }
}
