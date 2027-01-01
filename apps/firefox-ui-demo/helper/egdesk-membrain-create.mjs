import { normalizeSubjectKey } from './egdesk-ontology-lint.mjs'
import { isProhibitedRecord, scopeAgentOf } from './egdesk-ontology-agent-scope.mjs'
import { choiceQuestion, compactText, decisionThresholds, readChoice, tableOptions, uniqueOptions, RECENT_MAX, RECENT_CHARS, cleanRecent, RECENT_HEADING, RECENT_ONLY_THIS, decisionInput } from './egdesk-decision-questions.mjs'
import { isOntologySelfDescription } from './egdesk-context-setup.mjs'
import { branchDescription, branchView, insideOptions, INSIDE_QUESTION_DROPPED } from './egdesk-membrain-branch.mjs'
import { checkTimeExpression, pastTimeQuestions, planTimeQuestions, planTimeSuffix, plannedTimeRecord, readPlanTime } from './egdesk-membrain-plan-time.mjs'

// MemBrain creates what the ontology does not have yet (round l, L101; flag EGDESK_MEMBRAIN_CREATE, default off, needs EGDESK_MEMBRAIN_ONTOLOGY).
//
// planCreate (propose step, writes nothing): the decision model reads one message and chooses (a) whether it describes the present state of a real thing of the
// person's, a plan for such a thing, or neither (a question, an assumption, someone else's thing, a negation, research only), and (b) which subject of the graph it is
// about, or CREATE_NONE for a new one. Code builds the option lists and applies the usual choice thresholds; it never decides by words.
// After the person confirms, the conversation's own subscription engine writes the subject's name, the components with their relations and a short page in one
// fixed JSON schema (checkCreateDraft); the store's applySnapshotCreate writes everything in one transaction.

// Person-facing words of this flow (round l, L101; not approved yet). The confirmation names the subject only when the graph already has it:
// a new subject has no name before the engine writes it (the decision model only chooses among options). The two body texts are written into the new concept pages.
// Round l (Main, copy check): 은/는 by the last Hangul syllable's final consonant; a name ending in digits or Latin letters keeps '은(는)'.
export const topicParticle = name => { const text = String(name ?? '').normalize('NFC').trim(); const code = text.charCodeAt(text.length - 1); if (!(code >= 0xac00 && code <= 0xd7a3)) return '은(는)'; return (code - 0xac00) % 28 ? '은' : '는' }
export const MEMBRAIN_CREATE_TEXT = Object.freeze({
  presentNew: '이 대화에서 말한 대상의 지금 상태를 온톨로지에 새로 기록할까요?',
  planNew: '이 대화에서 말한 대상의 계획을 온톨로지에 새로 기록할까요?',
  present: title => `"${title}"의 지금 상태를 온톨로지에 새로 기록할까요?`,
  plan: title => `"${title}"의 계획을 온톨로지에 새로 기록할까요?`,
  keepsOld: ' 지금 기록은 과거로 보관합니다.',
  subjectBody: name => `"${name}"${topicParticle(name)} 대화에서 처음 기록한 대상입니다.`,
  componentBody: (name, subject) => `"${subject}" 기록에서 쓰인 구성 요소 "${name}"입니다.`,
})

// Round l (L117, flag EGDESK_MEMBRAIN_PAST; not approved yet): words of the past-state flow. The confirmation line otherwise reuses the creation words above.
// A past state is only ever about the same subject's earlier composition, so the new-subject line says so too.
export const MEMBRAIN_PAST_TEXT = Object.freeze({
  pastNew: '이 대화에서 말한 대상의 지난 상태를 온톨로지에 새로 기록할까요?',
  past: title => `"${title}"의 지난 상태를 온톨로지에 새로 기록할까요?`,
  linksCurrent: ' 지금 기록이 이 지난 상태에서 이어지도록 연결합니다.',
  planTimeChanged: when => ` 계획 시점: ${when}`, // added to a plan-change confirmation line when the message names a new time (EGDESK_MEMBRAIN_PLAN_TIME)
  standsAlone: ' 지금 기록은 이미 다른 지난 기록에서 이어지고 있어, 이 기록은 이어짐 없이 따로 둡니다.',
})

// Round l 6th pass (L141, flag EGDESK_MEMBRAIN_REPLACE, default off; needs the create flag; not approved yet): a new present over an old present may leave out the part the message
// says was swapped for something else. The confirmation names it in the structure shape of MEMBRAIN_CHANGE_TEXT.confirm (from → new concept). Its words do not depend on a last syllable.
export const MEMBRAIN_REPLACE_TEXT = Object.freeze({
  dropped: (from, to) => ` (${from} → ${to})`,
  newConcept: '새 개념',
  withParts: ' 그 아래 구성도 함께 뺍니다.',
})
// Round l 6th pass (L143, flag EGDESK_MEMBRAIN_SUBJECT_DETAIL, default off; needs the create flag): the subject question's option description also names what the subject holds now and its open plan.
// Words for the decision model only (never shown to the person): `지금 구성: a, b; 계획: c`. The decision stays the model's, at the usual thresholds.
export const SUBJECT_DETAIL_TEXT = Object.freeze({
  now: names => `지금 구성: ${names.join(', ')}`,
  plan: names => `계획: ${names.join(', ')}`,
  join: '; ',
})
export const MAX_DETAIL_NAMES = 6
// Round l 7th pass (L147, same flag EGDESK_MEMBRAIN_SUBJECT_DETAIL): the subject question and its none option, worded for the decision model only (never shown to the person).
// A message that says a listed subject's name (or another name for the same thing) is that subject; the none option is only for a thing no listed subject is; a changed composition is not a new thing.
// The detail option description then names only the open plan (the present parts repeat the 'Holds' list and cost probability in the L143 measurement).
export const SUBJECT_QUESTION_TEXT = Object.freeze({
  question: none => `Which listed subject is the message about? If the message says the name of a listed subject, or another name for the same thing, it is that subject. A subject whose parts or setup change is still the same subject. Choose "${none}" only if the message is about a thing that none of the listed subjects is.`,
  earlier: ' If the Message names no thing itself, the thing it is about may be the one an earlier message of the person names.',
  none: 'The message is about a thing that is none of the listed subjects. A listed subject whose parts or setup change is not a new thing.',
})
// Round z+ (Z-MB-DEV-ENTITY-fix / Z-MB-POSSESSIVE-SUB-fix): when creating/matching subjects on the broadSubject path
// (newThing or conflict on), distinguish an unlisted specifically named project, app, service, server, database, or
// system from generic listed subjects (such as a company server), keep possessive subcomponents of a listed subject
// on that listed owner subject, and recognize software projects/apps/services/servers/databases/systems as real things.
// Model-facing English only; off paths keep SUBJECT_QUESTION_TEXT and STATEMENT_KINDS byte-identical.
export const SUBJECT_QUESTION_DISTINCT_NAMED = Object.freeze({
  question: none => ` When the message explicitly frames an unlisted database, component, subsystem, or service as belonging to a listed subject (for example "X's database Y" / "X의 Y" / "the Y of X"), the subject is the listed owner subject X itself (not "${none}"). However, if the standalone top-level subject itself is an unlisted distinct specific project, app, service, server, database, or system that is not in the list and is not presented as part of a listed subject (for example a named app or service when only a generic or different server is listed), it is NOT that listed subject: choose "${none}".`,
  none: ' Do not choose this when an unlisted database, component, subsystem, or service is explicitly framed as belonging to a listed subject (for example "X\'s database Y" / "X의 Y" / "the Y of X"): choose that listed owner subject X instead. Choose this option only when the standalone top-level subject itself is an unlisted distinct specific project, app, service, server, database, or system that is not in the list and is not presented as part of a listed subject (even if a generic or different server or system is listed).',
})
export const STATEMENT_KINDS_DEV_ENTITY = Object.freeze({
  present: ' This includes how a specific software project, app, service, server, database, or system of the person\'s work is configured, built, assembled, or runs right now.',
  plan: ' This includes a decided technical or build plan for a specific software project, app, service, server, database, or system of the person\'s work.',
})
export const REPLACE_NONE = '빠지는 것 없음'
export const CREATE_NONE = '목록에 없음'
export const STATEMENT_KINDS = Object.freeze({
  present: 'The message states how a real thing of the person (their company, team, equipment or system) is right now.',
  plan: 'The message states a decided plan for a real thing of the person that is not done yet.',
  neither: 'None of these: a question, an assumption or what-if, a request, something about another person or company, a denial, or only looking into options.',
})
// the extra option while EGDESK_MEMBRAIN_PAST is on (the question's options are unchanged while it is off)
export const PAST_STATEMENT = 'The message states how a real thing of the person (their company, team, equipment or system) used to be earlier, and that it is not so any more (for example "until last year", "at first").'
export const MAX_SUBJECT_OPTIONS = 200
export const MAX_COMPONENTS = 12
export const MAX_NAME = 40
const MAX_BODY_CHARS = 8000
export const RELATIONS = Object.freeze(['contains', 'runs_on', 'runs', 'composed_of', 'instance_of'])
const KINDS = Object.freeze(['hardware', 'software'])
// Round l (L114): the kinds of reference edge the seed snapshots declare between a part and the part it sits on / is an instance of.
export const LINK_RELATIONS = Object.freeze(['implemented_by', 'refers_to'])
export const MAX_LINKS = 24

const labelOfOccurrence = (occurrence, nodes) => compactText(occurrence?.label || nodes.get(occurrence?.conceptId)?.label || occurrence?.conceptId || '', 80)

const collectProhibitedIds = graph => {
  const blocked = new Set()
  for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const rule of list) {
      const id = typeof rule === 'string' ? rule.trim() : (rule && typeof rule === 'object' ? (rule.factId ?? rule.nodeId ?? rule.targetId ?? rule.snapshotId ?? rule.refId ?? rule.id) : null)
      if (typeof id === 'string' && id.trim()) blocked.add(id.trim())
    }
  }
  for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (!node || typeof node !== 'object' || !isProhibitedRecord(node)) continue
    if (typeof node.id === 'string' && node.id.trim()) blocked.add(node.id.trim())
    if (typeof node.snapshotId === 'string' && node.snapshotId.trim()) blocked.add(node.snapshotId.trim())
  }
  for (const snap of Array.isArray(graph?.snapshots) ? graph.snapshots : []) {
    if (!snap || typeof snap !== 'object' || !isProhibitedRecord(snap)) continue
    for (const k of [snap.snapshotId, snap.id, snap.rootRef]) if (typeof k === 'string' && k.trim()) blocked.add(k.trim())
  }
  return blocked
}

/** The subjects of the graph (one per snapshot subject): { subjectId, label, hasPresent, hasPlan, description }. */
export function subjectsOfGraph(graph, { detail = false, planOnly = false } = {}) {
  const blocked = collectProhibitedIds(graph)
  const nodes = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).filter(node => node && typeof node === 'object' && !isProhibitedRecord(node) && !blocked.has(node.id)).map(node => [node.id, node]))
  const occsBySnap = new Map()
  for (const item of Array.isArray(graph?.occurrences) ? graph.occurrences : []) {
    if (!item || typeof item.snapshotId !== 'string' || isProhibitedRecord(item) || blocked.has(item.refId) || blocked.has(item.conceptId)) continue
    let list = occsBySnap.get(item.snapshotId)
    if (!list) { list = []; occsBySnap.set(item.snapshotId, list) }
    list.push(item)
  }
  const out = new Map()
  for (const snapshot of Array.isArray(graph?.snapshots) ? graph.snapshots : []) {
    if (!snapshot?.subjectId || isProhibitedRecord(snapshot) || blocked.has(snapshot.snapshotId) || blocked.has(snapshot.id) || blocked.has(snapshot.subjectId)) continue
    const entry = out.get(snapshot.subjectId) ?? { subjectId: snapshot.subjectId, label: '', hasPresent: false, hasPlan: false, parts: [], nowParts: [], planParts: [], planRoot: '' }
    const occurrences = occsBySnap.get(snapshot.snapshotId) ?? []
    const root = occurrences.find(item => item.parentRef == null)
    if (root && (!entry.label || snapshot.timeSlice === 'present')) entry.label = labelOfOccurrence(root, nodes)
    if (snapshot.timeSlice === 'present') entry.hasPresent = true
    if (snapshot.timeSlice === 'future' && snapshot.status === 'planned') entry.hasPlan = true
    const openPlan = snapshot.timeSlice === 'future' && snapshot.status === 'planned'
    if (openPlan && root && !entry.planRoot) entry.planRoot = labelOfOccurrence(root, nodes)
    for (const occurrence of occurrences) {
      if (occurrence.parentRef == null) continue
      const text = labelOfOccurrence(occurrence, nodes)
      if (text && !entry.parts.includes(text)) entry.parts.push(text)
      if (text && snapshot.timeSlice === 'present' && !entry.nowParts.includes(text)) entry.nowParts.push(text)
      if (text && openPlan && !entry.planParts.includes(text)) entry.planParts.push(text)
    }
    out.set(snapshot.subjectId, entry)
  }
  return [...out.values()].filter(entry => entry.label).map(({ parts, nowParts, planParts, planRoot, ...entry }) => {
    const base = parts.length ? compactText(`Holds: ${parts.join(', ')}`, 240) : 'A recorded subject'
    if (!detail) return { ...entry, description: base }
    // the plan's own names: its parts the present does not already hold (a plan repeats what stays); none left: the plan's root name
    const fresh = planParts.filter(name => !nowParts.includes(name))
    const planNames = fresh.length ? fresh : entry.hasPlan && planRoot ? [planRoot] : []
    const pieces = [nowParts.length && !planOnly ? SUBJECT_DETAIL_TEXT.now(nowParts.slice(0, MAX_DETAIL_NAMES)) : '', planNames.length ? SUBJECT_DETAIL_TEXT.plan(planNames.slice(0, MAX_DETAIL_NAMES)) : ''].filter(Boolean)
    // the detail comes first: the option description is cut at 240 characters later, the older 'Holds' list is the part that may be cut
    return { ...entry, description: pieces.length ? `${compactText(pieces.join(SUBJECT_DETAIL_TEXT.join), 150)}. ${base}` : base }
  })
}

/**
 * readChangeTime({ message, client, sentAt, thresholds, timeoutMs, signal }) → { found: boolean, plannedTime: record|null, receipt }
 * A plan CHANGE message that states a new time: one decision call, the same questions and arithmetic as a new plan. A failure or an unsure answer finds nothing
 * and the plan keeps the time it had. A base other than the sending moment has no quoted words here, so nothing is recorded for it.
 */
export async function readChangeTime({ message, client, sentAt = Date.now(), thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client) return { found: false, plannedTime: null, receipt: { found: false, reason: 'not_configured' } }
  try {
    const timed = await client.decide({ input: `Message:\n${String(message || '').trim()}`, questions: planTimeQuestions(), timeoutMs, signal })
    const read = readPlanTime(timed?.answers, { sentAt, thresholds: overrides })
    // only a dated answer replaces what the plan had: with no quoted words, an undated record would erase a known time for nothing
    const record = plannedTimeRecord(read, null)
    const plannedTime = record && record.start ? record : null
    return { found: plannedTime !== null, plannedTime, receipt: { usage: timed?.usage, found: plannedTime !== null, basis: read?.basis ?? null, unit: read?.unit ?? null, dated: Boolean(read?.start) } }
  } catch { return { found: false, plannedTime: null, receipt: { found: false, reason: 'unreachable' } } }
}

/**
 * Round l 6th pass (L141): the old present's parts (never its root) as the options of ONE choice question (name membrain_create_dropped) plus REPLACE_NONE. Code builds the list only;
 * the decision model picks. → { parts: [{ label, description, item: occurrence }] } or null when the subject has no present or no part.
 */
export function replaceCandidates(graph, subjectId) {
  const present = (Array.isArray(graph?.snapshots) ? graph.snapshots : []).find(item => item?.subjectId === subjectId && item.timeSlice === 'present')
  if (!present) return null
  const nodes = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).filter(node => node && typeof node === 'object').map(node => [node.id, node]))
  const occurrences = (Array.isArray(graph?.occurrences) ? graph.occurrences : []).filter(item => item?.snapshotId === present.snapshotId)
  const parts = []
  for (const occurrence of occurrences) {
    if (occurrence.parentRef == null) continue
    const parent = occurrences.find(item => item.refId === occurrence.parentRef)
    parts.push({ label: labelOfOccurrence(occurrence, nodes), description: `${occurrence.relation}${parent ? ` of ${labelOfOccurrence(parent, nodes)}` : ''}`, item: occurrence })
  }
  return parts.length ? { parts, occurrences } : null
}

/** The part and everything below it (refIds, the part first). */
export function partWithBelow(occurrences, refId) {
  const list = Array.isArray(occurrences) ? occurrences : []
  const out = [refId]
  for (let index = 0; index < out.length; index++) for (const item of list) if (item && item.parentRef === out[index] && item.refId != null && !out.includes(item.refId)) out.push(item.refId)
  return out
}

/**
 * readReplaced({ graph, subjectId, message, client, thresholds?, timeoutMs?, signal?, recent? }) → { drop: { refId, label, below: number }|null, receipt }
 * One decision call after a present state of a listed subject was found: which listed part of its present composition does the message say was swapped for something else
 * or taken away? Nothing unsure, unreadable or failing drops anything (the new present then carries everything over, as before).
 */
export async function readReplaced({ graph, subjectId, message, client, thresholds: overrides, timeoutMs, signal, recent: _recent = [], branch = false } = {}) {
  const found = replaceCandidates(graph, subjectId)
  if (!client || !found) return { drop: null, receipt: { state: 'skipped' } }
  const thresholds = decisionThresholds(overrides)
  // L146: the subject is already chosen, so the earlier messages of the person (they only tell WHICH thing a message is about) are NOT sent: the measured input is the Message and the parts alone (a real window with earlier lines did not drop the part the Message named)
  const earlier = []
  // L144 (branch, off unless asked: the flat list measured 100%, the branch list 50%): only the branches are options (names below and aliases in the option text); a branch with parts below is asked once more
  const nodeMap = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).filter(node => node && typeof node === 'object').map(node => [node.id, node]))
  const labelOf = occurrence => labelOfOccurrence(occurrence, nodeMap)
  const view = branch ? branchView(found.occurrences, nodeMap, labelOf) : null
  const listed = view ? found.parts.filter(part => view.branches.some(entry => entry.occurrence === part.item)).map(part => { const entry = view.branches.find(item => item.occurrence === part.item); return { ...part, description: branchDescription(part.description, { below: entry.below, aliases: view.aliasesOf(part.item), labelOf }) } }) : found.parts
  const options = uniqueOptions([{ label: REPLACE_NONE, description: 'The message only adds to the composition, or changes nothing in it: no listed part was swapped for something else or taken away.', item: null }, ...listed.slice(0, 200)])
  const input = `${decisionInput(message, earlier)}\n\nParts now recorded: ${listed.slice(0, 200).map(item => item.label).join(', ')}`
  let result
  try { result = await client.decide({ input, questions: [choiceQuestion('membrain_create_dropped', `The Message says a recorded thing of the person changed. Which listed part does the Message say was replaced by something else, or is gone now? Choose "${REPLACE_NONE}" if the Message only adds something or none of them is replaced.` + (earlier.length ? RECENT_ONLY_THIS : ''), options)], timeoutMs, signal }) }
  catch { return { drop: null, receipt: { state: 'unreachable' } } }
  const pick = readChoice(result?.answers, 'membrain_create_dropped', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { usage: result?.usage, value: pick.value, confidence: pick.confidence, state: pick.state }
  if (pick.state !== 'accepted') return { drop: null, receipt }
  let part = options.find(option => option.value === pick.value)?.item ?? null
  if (!part) return { drop: null, receipt }
  const entry = view?.branches.find(item => item.occurrence === part)
  if (entry && entry.below.length) {
    const inside = insideOptions(entry, { labelOf, aliasesOf: view.aliasesOf })
    let again
    try { again = await client.decide({ input: `${input}\nBranch: ${labelOf(part)}`, questions: [choiceQuestion('membrain_create_dropped_inside', INSIDE_QUESTION_DROPPED(labelOf(part)) + (earlier.length ? RECENT_ONLY_THIS : ''), inside)], timeoutMs, signal }) }
    catch { return { drop: null, receipt: { ...receipt, inside: { state: 'unreachable' } } } }
    const second = readChoice(again?.answers, 'membrain_create_dropped_inside', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.inside = { value: second.value, confidence: second.confidence, state: second.state }
    if (second.state !== 'accepted') return { drop: null, receipt }
    part = inside.find(option => option.value === second.value)?.item ?? null
    if (!part) return { drop: null, receipt }
  }
  const refs = partWithBelow(found.occurrences, part.refId)
  return { drop: { refId: part.refId, label: labelOfOccurrence(part, nodeMap), below: refs.length - 1 }, receipt }
}

/** Round l (L117): what a new past state would do to the subject's present: 'links' (the present continues from nothing yet), 'alone' (it already continues from another past), null (no present). */
export function pastContinuationOf(graph, subjectId) {
  const present = (Array.isArray(graph?.snapshots) ? graph.snapshots : []).find(item => item?.subjectId === subjectId && item.timeSlice === 'present')
  if (!present) return null
  return present.continuesFrom == null ? 'links' : 'alone'
}

/**
 * planCreate({ graph, message, client, thresholds?, timeoutMs?, signal?, planTime?, past?, sentAt? })
 * → { status: 'create', create: { mode: 'present'|'plan'|'past', subjectId: string|null, subjectLabel: string|null, hasPresent }, receipt }
 *   | { status: 'none'|'uncertain'|'fallback'|'skipped', reason?, receipt? }
 */
// Round l (L128): the person's earlier messages of the same conversation (at most 3, 500 characters each, oldest first) are shown to the decision model as context only,
// so a sentence like "내년엔 서버 랙으로 바꿀 거야" can find the thing an earlier sentence named. They are never the statement's ground and never recorded. Empty: nothing changes.
export { RECENT_MAX, RECENT_CHARS, cleanRecent, RECENT_HEADING, RECENT_ONLY_THIS, decisionInput }

// Round l 8th pass (L149, flag EGDESK_MEMBRAIN_CHANGE_FACT, default off; needs the replace flag; model instruction only): a new present that drops nothing and adds no part would be the same composition
// as the old present ('we raised the memory to 64GB'), so it is not proposed. The decision model answers the question below; unsure or failing proposes as before.
export const SAME_COMPOSITION_TEXT = Object.freeze({
  question: 'Does the Message name a part that the composition now has and that is not among the parts now recorded? Only a changed value, size or amount of a recorded part is not a new part.',
  adds: 'The Message names a part (a component or a replacement) that is not among the parts now recorded.',
  same: 'The Message names no part beyond the recorded ones: it only changes a value, size or amount of a recorded part, or says nothing about the parts.',
})
export async function planCreate({ graph, message, client, thresholds: overrides, timeoutMs, signal, planTime = false, past = false, sentAt = Date.now(), recent = [], replace = false, replaceBranch = false, subjectDetail = false, changeFact = false, broadSubject = false } = {}) {
  if (!client) return { status: 'skipped', reason: 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  const subjects = subjectsOfGraph(graph, subjectDetail ? { detail: true, planOnly: true } : undefined).slice(0, MAX_SUBJECT_OPTIONS)
  const earlier = cleanRecent(recent)
  const broadSubjectOn = broadSubject === true
  const statementTable = broadSubjectOn
    ? {
        present: STATEMENT_KINDS.present + STATEMENT_KINDS_DEV_ENTITY.present,
        plan: STATEMENT_KINDS.plan + STATEMENT_KINDS_DEV_ENTITY.plan,
        ...(past ? { past: PAST_STATEMENT } : {}),
        neither: STATEMENT_KINDS.neither,
      }
    : (past ? { present: STATEMENT_KINDS.present, plan: STATEMENT_KINDS.plan, past: PAST_STATEMENT, neither: STATEMENT_KINDS.neither } : STATEMENT_KINDS)
  const questions = [choiceQuestion('statement', 'What does the message tell about a real thing of the person?' + (earlier.length ? RECENT_ONLY_THIS : ''), tableOptions(statementTable))]
  let subjectOptions = null
  if (subjects.length) {
    const baseSubjectOptions = uniqueOptions([...subjects.map(item => ({ label: item.label, description: item.description, item })),
      { label: CREATE_NONE, description: subjectDetail ? SUBJECT_QUESTION_TEXT.none : 'The message is about something none of the listed subjects is.', item: null }])
    subjectOptions = !broadSubjectOn ? baseSubjectOptions : baseSubjectOptions.map(opt => (opt.item === null ? { ...opt, description: opt.description + SUBJECT_QUESTION_DISTINCT_NAMED.none } : opt))
    const askedBase = subjectDetail ? SUBJECT_QUESTION_TEXT.question(CREATE_NONE) : `Which listed subject is the message about? Choose "${CREATE_NONE}" if it is about something else, a new thing. The same thing under another name is the listed subject.`
    const asked = askedBase + (broadSubjectOn ? SUBJECT_QUESTION_DISTINCT_NAMED.question(CREATE_NONE) : '')
    questions.push(choiceQuestion('subject', `${asked}${earlier.length ? SUBJECT_QUESTION_TEXT.earlier : ''}`, subjectOptions))
  }
  let result
  try { result = await client.decide({ input: decisionInput(message, earlier), questions, timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const statement = readChoice(result?.answers, 'statement', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.create', usage: result?.usage, statement: { value: statement.value, confidence: statement.confidence, state: statement.state } }
  if (statement.state !== 'accepted') return { status: 'uncertain', receipt }
  if (statement.value === 'neither') return { status: 'none', receipt }
  if (!['present', 'plan', ...(past ? ['past'] : [])].includes(statement.value)) return { status: 'uncertain', receipt }
  let chosen = null
  if (subjectOptions) {
    const pick = readChoice(result?.answers, 'subject', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.subject = { value: pick.value, confidence: pick.confidence, state: pick.state }
    if (pick.state !== 'accepted') return { status: 'uncertain', receipt }
    const option = subjectOptions.find(item => item.value === pick.value)
    if (!option) return { status: 'uncertain', receipt }
    chosen = option.item
  }
  if (chosen && statement.value === 'plan' && chosen.hasPlan) return { status: 'none', reason: 'plan_exists', receipt }
  const create = { mode: statement.value, subjectId: chosen?.subjectId ?? null, subjectLabel: chosen?.label ?? null, hasPresent: chosen?.hasPresent === true }
  // Round l 6th pass (L141, flag EGDESK_MEMBRAIN_REPLACE): a present over an existing present may leave out the part the message says was replaced; a failure or an unsure answer drops nothing.
  if (replace && statement.value === 'present' && chosen?.hasPresent) {
    const replaced = await readReplaced({ graph, subjectId: chosen.subjectId, message, client, thresholds: overrides, timeoutMs, signal, recent: earlier, branch: replaceBranch })
    receipt.replace = replaced.receipt
    if (replaced.drop) create.drop = replaced.drop
    if (changeFact === true && !replaced.drop && replaced.receipt?.state === 'accepted') {
      const parts = replaceCandidates(graph, chosen.subjectId)?.parts ?? []
      let asked = null
      try { asked = await client.decide({ input: `${decisionInput(message, [])}\n\nParts now recorded: ${parts.slice(0, 200).map(item => item.label).join(', ')}`, questions: [choiceQuestion('membrain_create_added', SAME_COMPOSITION_TEXT.question, tableOptions({ adds: SAME_COMPOSITION_TEXT.adds, same: SAME_COMPOSITION_TEXT.same }))], timeoutMs, signal }) } catch { receipt.added = { state: 'unreachable' } }
      if (asked) {
        const read = readChoice(asked?.answers, 'membrain_create_added', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
        receipt.added = { usage: asked?.usage, value: read.value, confidence: read.confidence, state: read.state }
        if (read.state === 'accepted' && read.value === 'same') return { status: 'none', reason: 'no_structure_change', receipt }
      }
    }
  }
  if (statement.value === 'past' && chosen) { const continues = pastContinuationOf(graph, chosen.subjectId); if (continues) create.continues = continues }
  // Round l (L117): a past state's time (`last year`, `in 2024`) is chosen by the decision model in its own call and counted back by code; a failure never blocks the past state.
  if (statement.value === 'past') {
    try {
      const timed = await client.decide({ input: `Message:\n${String(message || '').trim()}`, questions: pastTimeQuestions(), timeoutMs, signal })
      const read = readPlanTime(timed?.answers, { sentAt, thresholds: overrides, direction: 'past' })
      receipt.pastTime = { usage: timed?.usage, found: read !== null, basis: read?.basis ?? null, unit: read?.unit ?? null, dated: Boolean(read?.start) }
      if (read) create.pastTime = read
    } catch { receipt.pastTime = { found: false, reason: 'unreachable' } }
  }
  // Round l (L112, flag EGDESK_MEMBRAIN_PLAN_TIME): a plan's time is chosen by the decision model in its own call; a failure here never blocks the plan.
  if (planTime && statement.value === 'plan') {
    try {
      const timed = await client.decide({ input: `Message:\n${String(message || '').trim()}`, questions: planTimeQuestions(), timeoutMs, signal })
      const read = readPlanTime(timed?.answers, { sentAt, thresholds: overrides })
      receipt.planTime = { usage: timed?.usage, found: read !== null, basis: read?.basis ?? null, unit: read?.unit ?? null, dated: Boolean(read?.start) }
      if (read) create.plannedTime = read
    } catch { receipt.planTime = { found: false, reason: 'unreachable' } }
  }
  return { status: 'create', create, receipt }
}

/** The confirmation sentence (the existing subject's name when the graph has it). */
export function createConfirmText({ mode, subjectLabel, hasPresent, plannedTime, pastTime, continues, drop }) {
  if (mode === 'past') {
    const when = pastTime ? ` ${planTimeSuffix(pastTime)}` : ''
    const tail = continues === 'links' ? MEMBRAIN_PAST_TEXT.linksCurrent : continues === 'alone' ? MEMBRAIN_PAST_TEXT.standsAlone : ''
    return (subjectLabel ? MEMBRAIN_PAST_TEXT.past(subjectLabel) : MEMBRAIN_PAST_TEXT.pastNew) + when + tail
  }
  const time = mode === 'plan' && plannedTime ? ` ${planTimeSuffix(plannedTime)}` : ''
  if (!subjectLabel) return (mode === 'present' ? MEMBRAIN_CREATE_TEXT.presentNew : MEMBRAIN_CREATE_TEXT.planNew) + time
  return mode === 'present' ? MEMBRAIN_CREATE_TEXT.present(subjectLabel) + (drop ? MEMBRAIN_REPLACE_TEXT.dropped(drop.label, MEMBRAIN_REPLACE_TEXT.newConcept) + (drop.below > 0 ? MEMBRAIN_REPLACE_TEXT.withParts : '') : '') + (hasPresent ? MEMBRAIN_CREATE_TEXT.keepsOld : '') : MEMBRAIN_CREATE_TEXT.plan(subjectLabel) + time
}

/** Concepts the engine may reuse: real targets only (never the ontology's own description pages, snapshots or subjects' own pages). */
export function conceptPool(graph, { limit = 160, agentProfileId = null } = {}) {
  const blocked = collectProhibitedIds(graph)
  const owner = typeof agentProfileId === 'string' && agentProfileId ? agentProfileId : null
  return (Array.isArray(graph?.nodes) ? graph.nodes : []).filter(node => node && typeof node.id === 'string' && !blocked.has(node.id) && !isProhibitedRecord(node) && node.snapshotId == null && node.timeSlice == null
    && !isOntologySelfDescription(node)
    && (node.scope == null || (owner !== null && scopeAgentOf(node) === owner)) && node.type !== 'fact' && node.type !== 'agent_note').slice(0, limit).map(node => ({ id: node.id, label: compactText(node.label || node.id, MAX_NAME), type: node.type }))
}

export function createPrompt({ message, mode, existing = null, pool = [], base = null, withTime = false, removed = [] }) {
  const word = mode === 'present' ? 'the present state' : mode === 'past' ? 'an earlier state (it is not so any more)' : 'a plan (not done yet)'
  return [
    'You maintain a knowledge base for EG-Desk. The person described a real thing of theirs. Record it.',
    `Write ${word} of ${existing ? `the subject "${existing.label}"` : 'a subject that is not in the knowledge base yet'} as ONE JSON object and nothing else, with exactly these keys:`,
    existing ? '"subject": null' : `"subject": the subject's short name (one line, 1 to ${MAX_NAME} characters, in the language of the person's words)`,
    `"components": a list of at most ${MAX_COMPONENTS} parts ${existing && base ? 'that are NOT yet in the current composition below (an empty list if the person added none)' : 'that the person said it is made of or runs on'}, each {"name": one line of 1 to ${MAX_NAME} characters, "use": the id of the same thing from the concept list below or null, "parent": the 0-based index of an earlier part it belongs to or null for the subject itself, "relation": one of ${RELATIONS.join(', ')}, "kind": "hardware" or "software"}`,
    `"links": a list of at most ${MAX_LINKS} reference links between a part and the part it belongs to, each {"from": the 0-based index of the part it is a link from, or null for the subject itself, "to": the 0-based index of a part whose "parent" is exactly that "from", "relation": "implemented_by" (the thing is carried out by that part, for example the subject by the computer it runs on) or "refers_to" (the part points at one specific model or instance of it)}. Use [] if there is none`,
    '"body": the page text in Markdown, a short description of the subject',
    ...(withTime ? [`"time_expression": the words of the person that say WHEN the ${mode === 'past' ? 'earlier state was so' : 'plan happens'}, copied exactly from the person\'s words (one line), or null`] : []),
    'Use only what the person said. Do not invent details. Use "use" only when it is clearly the same thing as a listed concept.',
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    ...(base ? ['', `[current composition of ${existing?.label ?? ''}]\n${(base.parts ?? []).join(', ') || '(none)'}`, '', `[current page]\n${String(base.body ?? '').slice(0, 3000)}`] : []),
    ...(removed.length ? ['', `[parts the person says are gone from the composition, do not list them and do not describe them as present]\n${removed.join(', ')}`] : []),
    '', `[concept list: id | name]\n${pool.map(item => `${item.id} | ${item.label}`).join('\n').slice(0, 6000)}`,
  ].join('\n')
}

const isLine = text => typeof text === 'string' && text.trim() === text && text.length >= 1 && text.length <= MAX_NAME && !/[\r\n\0]/.test(text) && !text.includes('```') && !/^[{[]/.test(text)

/**
 * checkCreateDraft(raw, { existing, pool, takenSubjectLabels }) → { draft: { subject: string|null, components, body } } | { reason }
 * The engine's answer, checked before anything is written. Anything off writes nothing.
 */
export function checkCreateDraft(raw, { existing = false, pool = [], takenSubjectLabels = [], withTime = false, message = '', requireComponents = false, allowEmptyComponents = false, withDetail = false } = {}) {
  const rejected = (reasonDetail, reason = 'engine_draft_rejected') => withDetail ? { reason, reasonDetail } : { reason }
  if (typeof raw !== 'string') return rejected('no_text', 'engine_no_text')
  let text = raw.replace(/\r\n/g, '\n').trim()
  const fenced = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i)
  if (fenced) text = fenced[1].trim()
  if (!text) return rejected('empty', 'engine_empty')
  let value
  try { value = JSON.parse(text) } catch { return rejected('json') }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return rejected('keys')
  if (Object.keys(value).sort().join() !== (withTime ? 'body,components,links,subject,time_expression' : 'body,components,links,subject')) return rejected('keys')
  let subject = null
  if (existing) { if (value.subject !== null) return rejected('name') }
  else {
    const named = typeof value.subject === 'string' ? value.subject.normalize('NFC').trim().replace(/^(["'“‘「])(.*)(["'”’」])$/s, '$2').trim() : null
    if (!isLine(named)) return rejected('name', 'engine_name_rejected')
    const namedKey = normalizeSubjectKey(named)
    if (takenSubjectLabels.some(label => {
      const s = String(label).normalize('NFC').trim().toLowerCase()
      return s === named.toLowerCase() || (namedKey && normalizeSubjectKey(String(label)) === namedKey)
    })) return rejected('name', 'engine_name_rejected')
    subject = named
  }
  if (!Array.isArray(value.components) || value.components.length > MAX_COMPONENTS) return rejected('component_shape')
  if (((!existing && !allowEmptyComponents) || requireComponents) && value.components.length < 1) return rejected('components_empty')
  const ids = new Set(pool.map(item => item.id))
  const components = []
  for (const [index, item] of value.components.entries()) {
    if (item === null || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join() !== 'kind,name,parent,relation,use') return rejected('component_shape')
    const compName = typeof item.name === 'string' ? item.name.normalize('NFC') : item.name
    if (!isLine(compName)) return rejected('name', 'engine_name_rejected')
    if (item.use !== null && !(typeof item.use === 'string' && ids.has(item.use))) return rejected('component_use')
    if (item.parent !== null && !(Number.isInteger(item.parent) && item.parent >= 0 && item.parent < index)) return rejected('component_parent')
    if (!RELATIONS.includes(item.relation)) return rejected('relation')
    if (!KINDS.includes(item.kind)) return rejected('kind')
    components.push({ name: compName, use: item.use, parent: item.parent, relation: item.relation, kind: item.kind })
  }
  // Round l (L114): reference links between the parts; each follows containment, no duplicates, closed relation names
  if (!Array.isArray(value.links) || value.links.length > MAX_LINKS) return rejected('links')
  const links = []
  const seen = new Set()
  for (const item of value.links) {
    if (item === null || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join() !== 'from,relation,to') return rejected('links')
    if (!Number.isInteger(item.to) || item.to < 0 || item.to >= components.length) return rejected('links')
    if (item.from !== null && !(Number.isInteger(item.from) && item.from >= 0 && item.from < components.length)) return rejected('links')
    if (!LINK_RELATIONS.includes(item.relation) || components[item.to].parent !== item.from) return rejected('links')
    const marker = `${item.from}|${item.relation}|${item.to}`
    if (seen.has(marker)) return rejected('links')
    seen.add(marker)
    links.push({ from: item.from, relation: item.relation, to: item.to })
  }
  if (typeof value.body !== 'string') return rejected('body')
  const body = value.body.replace(/\r\n/g, '\n').trim()
  if (!body || body.includes('\0') || body.length > MAX_BODY_CHARS) return rejected('body', 'engine_text_rejected')
  // the quoted time words must be a piece of the message; anything else is dropped (the plan itself is still written)
  return { draft: { subject, components, links, body, ...(withTime ? { timeExpression: checkTimeExpression(value.time_expression, message) } : {}) } }
}

/** The store's input for a checked draft. */
export function createWrite({ mode, subjectId, subjectLabel = null, draft, plannedTime = null, pastTime = null, drop = null }) {
  const subject = subjectId ? { existingId: subjectId } : { newConcept: { label: draft.subject, body: `# ${draft.subject}\n\n${MEMBRAIN_CREATE_TEXT.subjectBody(draft.subject)}` } }
  const label = draft.subject ?? subjectLabel ?? ''
  const components = draft.components.map((item, index) => ({ key: `c${index}`, parentKey: item.parent === null ? null : `c${item.parent}`, relation: item.relation, kind: item.kind,
    ...(item.use ? { conceptId: item.use } : { newConcept: { label: item.name, body: `# ${item.name}\n\n${MEMBRAIN_CREATE_TEXT.componentBody(item.name, label || item.name)}` } }) }))
  const record = mode === 'plan' && plannedTime ? plannedTimeRecord(plannedTime, draft.timeExpression ?? null) : null
  const pastRecord = mode === 'past' && pastTime ? plannedTimeRecord(pastTime, draft.timeExpression ?? null) : null
  return { mode, subject, components, links: (draft.links ?? []).map(item => ({ fromKey: item.from === null ? null : `c${item.from}`, toKey: `c${item.to}`, relation: item.relation })), body: draft.body, ...(record ? { plannedTime: record } : {}), ...(pastRecord ? { pastTime: pastRecord } : {}), ...(drop && mode === 'present' ? { drop: { refId: drop.refId } } : {}) }
}
