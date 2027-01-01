import { normalizeSubjectKey } from './egdesk-ontology-lint.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { candidatesFromOntologyGraph, planTimelineTransition } from './egdesk-context-setup.mjs'
import { AGENT_SCOPE_TEXT, graphForAgent, isProhibitedRecord, sameCommonFactIds, scopeAgentOf, standingCommonFactIds } from './egdesk-ontology-agent-scope.mjs'
import { MEMBRAIN_FACT_TEXT, MEMBRAIN_GUIDE_TEXT, MEMBRAIN_NEW_THING_TEXT, guideConfirmText, guideNamePrompt, askRememberPrev, cleanPrev, factConfirmText, factStatementPrompt, multiFactConfirmText, MULTI_THING_TEXT, multiThingPrompt, recordedFactNames, cleanFactRecent, newFactConfirmText, newThingNamePrompt, planFact, prevFactConfirmText, readFactStatement, readMultiThings, withPreviousAnswer } from './egdesk-membrain-facts.mjs'
import { planTimeSuffix } from './egdesk-membrain-plan-time.mjs'
import { MEMBRAIN_PAST_TEXT, partWithBelow, readChangeTime, checkCreateDraft, conceptPool, createConfirmText, createPrompt, cleanRecent, createWrite, planCreate, subjectsOfGraph } from './egdesk-membrain-create.mjs'
import { branchDescription, branchView, insideOptions, INSIDE_QUESTION_PART } from './egdesk-membrain-branch.mjs'
import { buildSplitBatch, createProbeClient, createReplayClient } from './egdesk-membrain-split-batch.mjs'
import { correctionsForTurn, createCorrectionLog, recordedCorrections } from './egdesk-membrain-correction-first.mjs'
import { AUTO_CANCEL, AUTO_CORRECT, AUTO_CORRECTION_TURNS, AUTO_FORBID, AUTO_FORBID_DO_NOT_RECORD, AUTO_KEEP, MEMBRAIN_AUTO_TEXT, SHARED_FORBID_DELETE, SHARED_FORBID_KEEP, SHARED_FORBID_OTHER, askCorrection, askForbidIntent, askMemoryForbid, askSharedForbidFollowup, askedSharedForbid, autoSummary, judgedOf, memoryActionResultBlock, recordDetail, recordSummary, recordValue, recordTarget } from './egdesk-membrain-auto.mjs'
import { CONFLICT_MODES, conflictReceiptText, planConflict } from './egdesk-membrain-conflict.mjs'
import { windowLogProvenance } from './egdesk-ontology-window-log.mjs'
import { choiceQuestion, compactText, decisionInput, decisionThresholds, readChoice, RECENT_ONLY_THIS, uniqueOptions } from './egdesk-decision-questions.mjs'

// MemBrain's background ontology upkeep (round j, L71; flag EGDESK_MEMBRAIN_ONTOLOGY, default off).
//
// The person never edits the ontology by hand. A message such as "서버 랙으로 옮겼어" is read by the decision model
// (planTimelineTransition: which planned snapshot, and what happened to it); the person confirms the fixed sentence it proposes;
// only then a background job runs: the subscription engine writes the new present text on a private one-off turn (no run, no
// message, no activity; chat.internalText), the host checks that text, and the store's write path applies it in one transaction
// with the previous values and the provenance kept. Any failure writes nothing and leaves a closed reason in the job record.
// No paid generation API is involved: the text comes from the engine of the conversation the person confirmed in.

export const PROPOSAL_TTL_MS = 30 * 60 * 1000
export const JOB_TIMEOUT_MS = 90_000
// How long the question whether a forgotten value also goes from the memory everyone reads waits for its answer (the next message of that conversation).
export const SHARED_FORBID_TTL_MS = 10 * 60_000
const SHARED_ANSWERS = new Map([['shared_forbid_kept', 'shared_kept'], ['shared_forbid_gone', 'shared_gone']]) // the reason kept with such an answer → what the engine is told
// Round m (L194, flag EGDESK_MEMBRAIN_SPLIT, default off): sentence pieces of a mixed message (structure only; the decision model judges each piece).
export const SPLIT_MIN_CHARS = 8
export const SPLIT_MAX_PIECES = 3
export function splitSentences(message) {
  return String(message ?? '').split(/(?<=[.!?。！？])\s+|\n+/).map(piece => piece.trim()).filter(piece => piece.length >= SPLIT_MIN_CHARS).slice(0, SPLIT_MAX_PIECES)
}
const MAX_PENDING = 20
const MAX_JOBS = 50
const SNAPSHOT_PREFIX = 'ontology-snapshot:'
const MAX_BODY_CHARS = 8000

// The only new person-facing sentence of the plan-change flow (round j, L72; not approved yet). Its words do not depend on the title's last syllable.
// Round k (L76, not approved yet): when the plan's connection changes too, the confirmation names it in parentheses (from → to).
// A concept that does not exist yet is shown as newConcept until the engine has named it. conceptBody is the short text of such a new concept's page.
export const MEMBRAIN_CHANGE_TEXT = Object.freeze({
  confirm: (title, structure) => `"${title}" 계획을 이번 대화 내용으로 고칠까요?${structure ? ` (${structure.from} → ${structure.to ?? MEMBRAIN_CHANGE_TEXT.newConcept})` : ''} 지금 계획은 되돌릴 수 있게 기록해 둡니다.`,
  newConcept: '새 개념',
  conceptBody: ({ planTitle, from }) => `"${planTitle}" 계획에서 ${from} 대신 쓰기로 한 개념입니다.`,
})

// Round l (L129, flag EGDESK_MEMBRAIN_COMPLETE_CHECK; not approved yet): a completion report whose target differs from the plan's own parts. The confirmation says the plan
// is recorded as completed WITH the change (structure in parentheses, same shape as MEMBRAIN_CHANGE_TEXT.confirm). Its words do not depend on a last syllable.
export const MEMBRAIN_COMPLETE_TEXT = Object.freeze({
  changed: structure => ` (${structure.from} → ${structure.to ?? MEMBRAIN_CHANGE_TEXT.newConcept}) 계획과 다른 대상으로 바뀐 채 완료한 것으로 기록합니다.`,
})
// The two options of the completion check (question name plan_target).
export const TARGET_SAME = 'Same as the plan'
export const TARGET_DIFFERENT = 'Different from the plan'

// The two answers the decision model has besides a concept or occurrence of the graph (also the options' values).
export const STRUCTURE_NONE = '해당 없음'
export const CONCEPT_NONE = '목록에 없음'
export const MAX_CONCEPT_NAME = 40
// Round l 6th pass (L142, flag EGDESK_MEMBRAIN_STRUCTURE_QUESTION, default off; instruction texts in English, in these constants only): the part question defines which part a
// "X 말고 Y" / "X 대신 Y" message changes and each option says where that occurrence sits; the replacement question is paired with it (a new concept is the 'none' option).
export const STRUCTURE_QUESTION_PART = 'The message changes a plan. Which listed part of the plan does it replace with something else? When the message says "X 말고 Y" or "X 대신 Y" (the plan had X and now it is Y), the part that changes is X. Each option says where that part sits in the plan.'
export const CONCEPT_NONE_NEW = '없음(새 개념)'
export const STRUCTURE_QUESTION_REPLACEMENT = (from) => `What does the message replace "${from}" with? When the message says "X 말고 Y" or "X 대신 Y", Y is the replacement. Choose ${CONCEPT_NONE_NEW} if Y is not one of the listed concepts (it is a new concept).`
export const structurePartDescription = ({ relation, parent, layer, type }) => `Sits under ${parent ? `"${parent}"` : 'the plan'} as "${relation}"; layer ${layer ?? '-'}; type ${type ?? '-'}.`

const sha = value => createHash('sha256').update(String(value)).digest('hex')
const semanticGraphHash = graph => {
  if (!graph || typeof graph !== 'object') return ''
  const nodes = (Array.isArray(graph.nodes) ? graph.nodes : []).filter(n => n?.type !== 'place')
  const edges = (Array.isArray(graph.edges) ? graph.edges : []).filter(e => !(e?.kind === 'observation' && e?.relation === 'discussed_at'))
  return sha(JSON.stringify({
    nodes,
    edges,
    snapshots: Array.isArray(graph.snapshots) ? graph.snapshots : [],
    occurrences: Array.isArray(graph.occurrences) ? graph.occurrences : [],
    referenceEdges: Array.isArray(graph.referenceEdges) ? graph.referenceEdges : [],
  }))
}

/** The engine's text, checked before anything is written: non-empty plain text of bounded size. → { text } | { reason } */
/** 을/를 by the last Hangul syllable's final consonant; other endings (digits, Latin) keep the existing '을(를)'. */
export function objectParticle(word) {
  const last = [...String(word ?? '').normalize('NFC').trim()].at(-1)
  const code = last ? last.charCodeAt(0) : 0
  if (code < 0xac00 || code > 0xd7a3) return '을(를)'
  return (code - 0xac00) % 28 === 0 ? '를' : '을'
}
const fixParticle = (text, title) => (typeof text === 'string' ? text.replace(`"${title}"을(를)`, `"${title}"${objectParticle(title)}`) : text)

export function checkNarrative(raw) {
  if (typeof raw !== 'string') return { reason: 'engine_no_text' }
  let text = raw.replace(/\r\n/g, '\n').trim()
  const fenced = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i)
  if (fenced) text = fenced[1].trim()
  if (!text) return { reason: 'engine_empty' }
  if (text.includes('\0') || text.length > MAX_BODY_CHARS) return { reason: 'engine_text_rejected' }
  if (/^\s*(?:\{|\[)[\s\S]*(?:\}|\])\s*$/.test(text)) return { reason: 'engine_text_rejected' }
  return { text }
}

/** The engine's new concept name, checked before anything is written: one short plain line. → { name } | { reason } */
export function checkConceptName(raw, { notName } = {}) {
  if (typeof raw !== 'string') return { reason: 'engine_no_text' }
  let name = raw.normalize('NFC').trim()
  const quoted = name.match(/^(["'“‘「])(.*)(["'”’」])$/s)
  if (quoted) name = quoted[2].trim()
  if (!name) return { reason: 'engine_empty' }
  if (/[\r\n\0]/.test(name) || name.includes('```') || name.length > MAX_CONCEPT_NAME || /^[{\[]/.test(name)) return { reason: 'engine_name_rejected' }
  if (notName && name === String(notName).normalize('NFC').trim()) return { reason: 'engine_name_rejected' }
  return { name }
}

export function conceptNamePrompt({ message, planTitle, planBody, from }) {
  return [
    'You maintain a knowledge base for EG-Desk. The person said that, in a plan, one part is replaced by something that is not in the knowledge base yet.',
    `Reply with only the short name of what replaces "${from}": one line, 1 to ${MAX_CONCEPT_NAME} characters, in the language of the person's words. No quotes, no code, no explanation.`,
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    '', `[plan page: ${planTitle}]\n${String(planBody).slice(0, 4000)}`,
  ].join('\n')
}

export function narrativePrompt({ message, plannedTitle, plannedBody, currentTitle, currentBody, kind = 'complete', structureChange = null }) {
  if (kind === 'change') return [
    'You maintain a knowledge-base page for EG-Desk. The person just said that a PLANNED item is still a plan but its content has changed.',
    'Rewrite the PLANNED page so it states the revised plan, in the same language and Markdown style as the pages below. It stays a plan, not a fact that already happened.',
    'Use only facts found in the pages and in the person\'s words. Do not invent details. Reply with only the page text.',
    ...(structureChange ? ['', `[structure change recorded with this edit] The plan now uses "${structureChange.to}" in place of "${structureChange.from}".`] : []),
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    '', `[current page: ${currentTitle}]\n${String(currentBody).slice(0, 6000)}`,
    '', `[planned page: ${plannedTitle}]\n${String(plannedBody).slice(0, 6000)}`,
  ].join('\n')
  return [
    'You maintain a knowledge-base page for EG-Desk. The person just reported that a planned change has happened.',
    'Rewrite the PLANNED page as the new PRESENT page: say what is now true, in the same language and Markdown style as the pages below.',
    'Use only facts found in the pages and in the person\'s words. Do not invent details. Reply with only the page text.',
    ...(structureChange ? ['', `[structure change recorded with this edit] The plan was carried out with "${structureChange.to}" in place of "${structureChange.from}"; the new present page must state "${structureChange.to}".`] : []),
    '', `[person's words]\n${String(message).slice(0, 2000)}`,
    '', `[current page: ${currentTitle}]\n${String(currentBody).slice(0, 6000)}`,
    '', `[planned page: ${plannedTitle}]\n${String(plannedBody).slice(0, 6000)}`,
  ].join('\n')
}

/**
 * planDescription(graph, snapshotId) → 'Planned snapshot holds: A, B, …' or ''
 * The labels of the occurrences recorded in that snapshot, in their order, once each, clipped; what the decision model reads beside the plan's title.
 */
export function planDescription(graph, snapshotId) {
  const safeGraph = graphForAgent(graph, null)
  const labels = []
  for (const occurrence of Array.isArray(safeGraph?.occurrences) ? safeGraph.occurrences : []) {
    if (occurrence?.snapshotId !== snapshotId) continue
    const label = typeof occurrence.label === 'string' ? occurrence.label.replace(/\s+/g, ' ').trim() : ''
    if (label && !labels.includes(label)) labels.push(label)
  }
  if (!labels.length) return ''
  const text = `Planned snapshot holds: ${labels.join(', ')}`
  if (text.length <= 280) return text
  let end = 279
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return `${text.slice(0, end)}…`
}

/**
 * planSnapshotSummary(graph, snapshotId) → the plan snapshot node's own summary sentence as one line (at most PLAN_SUMMARY_MAX characters), or ''.
 * Round l (L130, flag EGDESK_MEMBRAIN_PLAN_SUMMARY): a plan made in conversation carries a sentence of its own ('회사 서버를 서버 랙으로 바꿀 계획이다.').
 * planItemSummary(graph, snapshotId, { rich }) → what the decision model reads beside the plan's title: rich off = planDescription (as before);
 * rich on = 'node summary | planDescription' (either part alone when the other is empty). Never decides anything.
 */
export const PLAN_SUMMARY_MAX = 200
export function planSnapshotSummary(graph, snapshotId) {
  const safeGraph = graphForAgent(graph, null)
  const nodes = (Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).filter(node => node && node.snapshotId === snapshotId && typeof node.summary === 'string' && node.summary.trim())
  const node = nodes.find(item => item.type === 'composite_snapshot') ?? nodes[0]
  return node ? compactText(node.summary, PLAN_SUMMARY_MAX) : ''
}
export function planItemSummary(graph, snapshotId, { rich = false } = {}) {
  const held = planDescription(graph, snapshotId)
  if (!rich) return held
  return [planSnapshotSummary(graph, snapshotId), held].filter(Boolean).join(' | ')
}

/**
 * planStructureChange({ graph, snapshotId, planTitle, message, client, thresholds?, timeoutMs?, signal? })
 * Round k (L76). After the decision model said 'changed', it also picks, in two choices, (a) which occurrence of that plan is replaced (or none) and
 * (b) by which concept of the graph (same layer and type as the replaced one) or none of them. The choices are the model's; code only builds the
 * option lists and reads the answers with the usual choice thresholds. Nothing is written here.
 * → { status: 'none'|'uncertain'|'fallback'|'structure', structure?: { refId, fromConceptId, from, toConceptId: string|null, to: string|null }, receipt }
 * An answer that is unsure, unreadable or fails leaves the plan's text-only change (no structure).
 */
export async function planStructureChange({ graph, snapshotId, planTitle, message, client, thresholds: overrides, timeoutMs, signal, recent = [], structureQuestion = false } = {}) {
  const thresholds = decisionThresholds(overrides)
  const safeGraph = graphForAgent(graph, null)
  const nodes = new Map((Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).map(node => [node.id, node]))
  const asked = structureQuestion === true
  const parts = []
  const labelOf = occurrence => compactText(occurrence.label || nodes.get(occurrence.conceptId)?.label || occurrence.conceptId, 80)
  const occurrences = (Array.isArray(safeGraph?.occurrences) ? safeGraph.occurrences : []).filter(item => item?.snapshotId === snapshotId)
  // L144 (same flag): only the branches are options (see egdesk-membrain-branch.mjs); the names below a branch and the concept's aliases go into its option text
  const view = asked ? branchView(occurrences, nodes, labelOf) : null
  const branchOf = occurrence => view?.branches.find(entry => entry.occurrence === occurrence)
  const leafParts = []
  for (const occurrence of occurrences) {
    if (occurrence.parentRef == null || !nodes.has(occurrence.conceptId)) continue // the root is the plan's subject itself
    const parent = occurrences.find(item => item.refId === occurrence.parentRef)
    const held = nodes.get(occurrence.conceptId)
    const base = asked ? structurePartDescription({ relation: occurrence.relation, parent: parent ? labelOf(parent) : '', layer: held?.layer, type: held?.type }) : `${occurrence.relation}${parent ? ` of ${labelOf(parent)}` : ''}`
    if (view && !branchOf(occurrence)) {
      const aliases = view.aliasesOf(occurrence)
      leafParts.push({ label: labelOf(occurrence), description: `${base}${aliases.length ? ` Also called: ${aliases.join(', ')}.` : ''}`, item: occurrence })
      continue
    }
    parts.push({ label: labelOf(occurrence), description: view ? branchDescription(base, { below: branchOf(occurrence).below, aliases: view.aliasesOf(occurrence), labelOf }) : base, item: occurrence })
  }
  if (!client || !parts.length) return { status: 'none', receipt: null }
  const input = `${decisionInput(message, recent)}\n\nPlan: ${compactText(planTitle, 120)}`
  const only = cleanRecent(recent).length ? RECENT_ONLY_THIS : ''
  const options = uniqueOptions([{ label: STRUCTURE_NONE, description: 'The message changes the plan without replacing any listed part by another.', item: null }, ...parts])
  const receipt = { useCase: 'timeline.structure' }
  let first
  try {
    first = await client.decide({ input, questions: [choiceQuestion('plan_part', (asked ? STRUCTURE_QUESTION_PART : 'The message changes a plan. Which listed part of the plan does it replace with something else?') + only, options)], timeoutMs, signal })
  } catch { return { status: 'fallback', receipt } }
  const pick = readChoice(first.answers, 'plan_part', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  Object.assign(receipt, { part: { value: pick.value, confidence: pick.confidence, state: pick.state }, usage: first.usage })
  let part = pick.state === 'accepted' ? (options.find(option => option.value === pick.value)?.item ?? null) : null
  if (!part && view && leafParts.length && (pick.state === 'uncertain' || pick.state === 'accepted')) {
    const leafOptions = uniqueOptions([{ label: STRUCTURE_NONE, description: 'The message changes the plan without replacing any listed part by another.', item: null }, ...leafParts])
    let leafFirst
    try {
      leafFirst = await client.decide({ input, questions: [choiceQuestion('plan_part', STRUCTURE_QUESTION_PART + only, leafOptions)], timeoutMs, signal })
    } catch { return { status: 'fallback', receipt } }
    const leafPick = readChoice(leafFirst.answers, 'plan_part', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.leafPart = { value: leafPick.value, confidence: leafPick.confidence, state: leafPick.state }
    if (leafPick.state !== 'accepted') return { status: 'uncertain', receipt }
    const leafChosen = leafOptions.find(option => option.value === leafPick.value)?.item ?? null
    if (!leafChosen) return { status: 'none', receipt }
    receipt.branchPart = receipt.part
    receipt.part = receipt.leafPart
    part = leafChosen
  } else {
    if (pick.state !== 'accepted') return { status: 'uncertain', receipt }
    if (!part) return { status: 'none', receipt }
  }
  // L144: a branch with parts below is asked once more: all of it, or one part inside it (unsure: nothing is proposed)
  const entry = branchOf(part)
  if (entry && entry.below.length) {
    const inside = insideOptions(entry, { labelOf, aliasesOf: view.aliasesOf })
    let again
    try { again = await client.decide({ input: `${input}\nBranch: ${labelOf(part)}`, questions: [choiceQuestion('plan_part_inside', INSIDE_QUESTION_PART(labelOf(part)) + only, inside)], timeoutMs, signal }) } catch { return { status: 'fallback', receipt } }
    const second = readChoice(again.answers, 'plan_part_inside', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.inside = { value: second.value, confidence: second.confidence, state: second.state }
    if (second.state !== 'accepted') return { status: 'uncertain', receipt }
    part = inside.find(option => option.value === second.value)?.item ?? null
    if (!part) return { status: 'uncertain', receipt }
  }
  const from = nodes.get(part.conceptId)
  if (!from) return { status: 'uncertain', receipt }
  const pool = [...nodes.values()].filter(node => node.id !== from.id && node.layer === from.layer && node.type === from.type && node.snapshotId == null && node.timeSlice == null && node.scope == null && !isProhibitedRecord(node) && node.type !== 'fact' && node.type !== 'agent_note').slice(0, 253)
  const toOptions = uniqueOptions([...pool.map(node => ({ label: node.label || node.id, description: node.summary, item: node })),
    { label: asked ? CONCEPT_NONE_NEW : CONCEPT_NONE, description: asked ? 'What replaces it is not among the listed concepts: a new concept.' : 'None of the listed concepts is what replaces it.', item: null }])
  let toId = null, toLabel = null
  if (pool.length) {
    let second
    try {
      second = await client.decide({ input: `${input}\nReplaced part: ${labelOf(part)}`, questions: [choiceQuestion('replacement', asked ? STRUCTURE_QUESTION_REPLACEMENT(labelOf(part)) : `What does the message replace "${labelOf(part)}" with? Choose ${CONCEPT_NONE} if the listed concepts do not include it.` + only, toOptions)], timeoutMs, signal })
    } catch { return { status: 'fallback', receipt } }
    const to = readChoice(second.answers, 'replacement', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
    receipt.replacement = { value: to.value, confidence: to.confidence, state: to.state }
    if (to.state !== 'accepted') return { status: 'uncertain', receipt }
    if (!toOptions.some(option => option.value === to.value)) return { status: 'uncertain', receipt }
    const chosen = toOptions.find(option => option.value === to.value)?.item ?? null
    if (chosen) { toId = chosen.id; toLabel = chosen.label || chosen.id }
  }
  return { status: 'structure', structure: { refId: part.refId, fromConceptId: from.id, from: from.label || from.id, toConceptId: toId, to: toLabel }, receipt }
}

/**
 * planCompleteTarget({ graph, snapshotId, planTitle, message, client, thresholds?, recent?, ... })
 * Round l (L129, flag EGDESK_MEMBRAIN_COMPLETE_CHECK). A completion report is first asked whether it speaks of the plan's own parts or of something
 * else (question plan_target). 'same' leaves the report as it is; a sure 'different' asks planStructureChange which part is replaced by what;
 * anything unsure, unreadable, failing, or a different target that cannot be named is 'rest' (nothing is proposed). Nothing is written here.
 * → { status: 'same'|'structure'|'rest', structure?, receipt }
 */
export async function planCompleteTarget({ graph, snapshotId, planTitle, message, client, thresholds: overrides, timeoutMs, signal, recent = [], richSummary = false, checkValue = false, checkChange = false, structureQuestion = false } = {}) {
  const thresholds = decisionThresholds(overrides)
  const hasParts = (Array.isArray(graph?.occurrences) ? graph.occurrences : []).some(item => item?.snapshotId === snapshotId && item.parentRef != null)
  if (!client || (!hasParts && !checkValue && !checkChange)) return { status: checkValue || checkChange ? 'rest' : 'same', receipt: null }
  const only = cleanRecent(recent).length ? RECENT_ONLY_THIS : ''
  const held = richSummary ? planItemSummary(graph, snapshotId, { rich: true }) : planDescription(graph, snapshotId) // L130: flag EGDESK_MEMBRAIN_PLAN_SUMMARY adds the plan node's own sentence
  const options = checkChange
    ? uniqueOptions([
        { label: 'plan_change', description: 'The message changes the listed future plan itself (for example replacing a planned part or component, or moving the plan\'s target date or schedule).', item: 'plan_change' },
        { label: 'changed', description: 'Only a standalone fact, operating setting, recurring schedule or cadence, policy or rule, owner, responsible team or department, location, or value is stated or corrected; the listed future plan itself is not changed.', item: 'fact' },
        { label: 'none', description: 'The message establishes neither a change to the listed future plan nor a concrete fact or operating value update.', item: 'rest' }])
    : uniqueOptions([
        { label: TARGET_SAME, description: checkValue ? "The message establishes completion of the whole plan as described." : "The message speaks of the plan's own listed parts as they are.", item: 'same' },
        { label: TARGET_DIFFERENT, description: checkValue ? "The whole plan was completed with a substitution for a listed part." : "The message speaks of something other than the plan's listed parts (another thing instead of one of them).", item: 'different' },
        ...(checkValue ? [{ label: 'changed', description: 'Only a fact, value, location, or state update (or correction) is stated; the message does not establish completion of the whole plan.', item: 'fact' },
          { label: 'none', description: 'The message does not establish either a concrete fact, value, location, or state update or completion of the whole plan.', item: 'rest' }] : [])])
  const prompt = checkChange
    ? 'Does this message change the listed future plan itself (such as replacing a planned part or moving the plan\'s target date), or does it only state or correct a standalone fact, operating setting, recurring schedule or cadence, rule, owner, team, location, or numeric value about the same subject without changing the future plan? Sharing a subject with the plan is not evidence of a plan change.'
    : checkValue
      ? 'What does this message establish: completion of the whole listed plan (as planned or with a substitution), only a fact, value, location, or state update (or correction) without completing the whole plan, or neither? Sharing a subject is not evidence of completion.'
      : 'The message reports that a plan is done. Does it speak of the same things the plan lists, or of something different from them?'
  const receipt = { useCase: 'timeline.complete_target' }
  let answered
  try {
    answered = await client.decide({ input: `${decisionInput(message, recent)}\n\nPlan: ${compactText(planTitle, 120)}${held ? `\n${held}` : ''}`,
      questions: [choiceQuestion('plan_target', prompt + only, options)], timeoutMs, signal })
  } catch { return { status: 'rest', receipt } }
  const pick = readChoice(answered.answers, 'plan_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  Object.assign(receipt, { target: { value: pick.value, confidence: pick.confidence, state: pick.state }, usage: answered.usage })
  if (pick.state !== 'accepted') return { status: 'rest', receipt }
  const chosen = options.find(option => option.value === pick.value)?.item
  if (chosen === 'fact') return { status: 'fact', ...(checkChange ? { forChange: true } : {}), receipt }
  if (chosen === 'plan_change') return { status: 'plan_change', receipt }
  if (chosen === 'same') return { status: 'same', receipt }
  if (chosen !== 'different') return { status: 'rest', receipt }
  const named = await planStructureChange({ graph, snapshotId, planTitle, message, client, thresholds: overrides, timeoutMs, signal, recent, ...(structureQuestion === true ? { structureQuestion: true } : {}) })
  receipt.structure = named.receipt
  return named.status === 'structure' ? { status: 'structure', structure: named.structure, receipt } : { status: 'rest', receipt }
}

/**
 * createMembrainOntology({ enabled, store, client, writeText, now?, thresholds?, timeoutMs? })
 *   enabled(): the flag. store(): the OntologyStore (or null). client: the decision-model client (decide()).
 *   writeText({ prompt, turn, signal }) → text | null: the subscription engine's one-off turn for the conversation named by turn.
 *   Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE): agentScope(): the flag. agentOf(turn) → { profileId, label } | null: the Agent whose conversation the turn belongs to.
 *   With both, a proposal from an Agent's conversation is written as that Agent's own record (the common layer stays as it is) unless the person
 *   confirms with scope 'common' (the 'promote' button). Without them (flag off) nothing below changes.
 */
/** Round m (L222): how long after a log row another conversation's identical message still counts as the same Board report. */
export const BOARD_REPORT_WINDOW_MS = 10 * 60 * 1000

export function createMembrainOntology({ enabled, dreamFor = null, oneTimeOf = null, dreamQuestions = null, createEnabled = false, planTime = false, planNoParts = false, factsEnabled = false, factSplit = false, past = false, store, client, writeText, now = Date.now, thresholds, timeoutMs = JOB_TIMEOUT_MS, fallbackActive = null, agentScope = false, agentOf = null, windowLog = false, roomOf = null, recentOf = null, recentContext = false, completeCheck = false, planSummary = false, planQuestion = false, factTargets = false, replace = false, structureQuestion = false, subjectDetail = false, partialStep = false, changeFact = false, newThing = false, factRecent = false, multiThing = false, rememberPrev = false, prevOf = null, split = false, guide = false, splitBatch = false, research = false, auto = false, unsure = false, failLine = false, failLog = null, conflict = false, receiptValue = false, correctionFirst = false, runsOf = null } = {}) {
  // Round l (L102, EGDESK_DECISION_FALLBACK): true while the other decision provider is the one answering. Its bars are stricter and plan
  // changes are rested for it, so nothing is proposed meanwhile. Absent (flag off): never.
  const resting = () => { try { return typeof fallbackActive === 'function' && fallbackActive() === true } catch { return false } }
  const on = () => { try { return (typeof enabled === 'function' ? enabled() : enabled) === true } catch { return false } }
  const scopeOn = () => { try { return (typeof agentScope === 'function' ? agentScope() : agentScope) === true } catch { return false } }
  // the Agent of this turn while the flag is on, else null (a failure to tell is 'no Agent': the report is then written as before, never to another Agent)
  const whoAsked = async turn => { if (!scopeOn() || typeof agentOf !== 'function') return null; try { const who = await agentOf(turn); return who && typeof who.profileId === 'string' && who.profileId ? { profileId: who.profileId, label: typeof who.label === 'string' && who.label ? who.label : null } : null } catch { return null } }
  // Null is a verified turn without an Agent. An absent run (including an evicted one) has no write authority.
  async function resolveAutoAgent(args) {
    if (!scopeOn()) return args
    let agent
    try { agent = args.agent !== undefined ? args.agent : await agentOf?.(args.turn) } catch { return null }
    if (agent !== null && !(typeof agent?.profileId === 'string' && agent.profileId)) return null
    return { ...args, agent, resolvedAgent: agent && { profileId: agent.profileId, label: typeof agent.label === 'string' && agent.label ? agent.label : null } }
  }
  // Round l (L101, flag EGDESK_MEMBRAIN_CREATE, default off; only with the ontology flag): conversations may also create subjects and snapshots.
  const createOn = () => { try { return on() && (typeof createEnabled === 'function' ? createEnabled() : createEnabled) === true } catch { return false } }
  // Round l (L112, flag EGDESK_MEMBRAIN_PLAN_TIME, default off; only with the create flag): a plan's time is recorded with the plan.
  const planTimeOn = () => { try { return createOn() && (typeof planTime === 'function' ? planTime() : planTime) === true } catch { return false } }
  const planNoPartsOn = () => { try { return createOn() && (typeof planNoParts === 'function' ? planNoParts() : planNoParts) === true } catch { return false } }
  // Round l (L117, flag EGDESK_MEMBRAIN_PAST, default off; only with the create flag): a past state of a real thing may be recorded too.
  const pastOn = () => { try { return createOn() && (typeof past === 'function' ? past() : past) === true } catch { return false } }
  // Round l 6th pass (L141, flag EGDESK_MEMBRAIN_REPLACE, default off; only with the create flag): a new present leaves out the part the message says was replaced.
  const subjectDetailOn = () => { try { return createOn() && (typeof subjectDetail === 'function' ? subjectDetail() : subjectDetail) === true } catch { return false } }
  const replaceOn = () => { try { return createOn() && (typeof replace === 'function' ? replace() : replace) === true } catch { return false } }
  // Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG, default off): the change record also keeps the room's name and a short piece of the message, for the ontology window. Off: provenance is as before.
  const windowLogOn = () => { try { return (typeof windowLog === 'function' ? windowLog() : windowLog) === true && typeof roomOf === 'function' } catch { return false } }
  const screenProvenance = (message, turn) => { if (!windowLogOn()) return {}; let roomName = null; try { roomName = roomOf(turn) } catch { roomName = null } return windowLogProvenance({ roomName, message }) }
  // Round l (L114, flag EGDESK_MEMBRAIN_FACTS, default off; only with the ontology flag): a concrete fact about a listed thing is kept as a fact node.
  const factsOn = () => { try { return on() && (typeof factsEnabled === 'function' ? factsEnabled() : factsEnabled) === true } catch { return false } }
  // Flag EGDESK_MEMBRAIN_FACT_SPLIT (default off; only with the facts flag): separates model-normalized displayFact from verbatim provenance quote.
  const factSplitOn = () => { try { return factsOn() && (typeof factSplit === 'function' ? factSplit() : factSplit) === true } catch { return false } }
  // Round l (L129, flag EGDESK_MEMBRAIN_RECENT_CONTEXT, default off): the plan-change judgments (which plan, what happened, which part) also see the earlier messages (context only).
  const recentOn = () => { try { return on() && (typeof recentContext === 'function' ? recentContext() : recentContext) === true } catch { return false } }
  // Round l (L129, flag EGDESK_MEMBRAIN_COMPLETE_CHECK, default off): a completion report is checked against the plan's own parts before it is proposed.
  const completeCheckOn = () => { try { return on() && (typeof completeCheck === 'function' ? completeCheck() : completeCheck) === true } catch { return false } }
  // Round l (L130, flag EGDESK_MEMBRAIN_PLAN_SUMMARY, default off): an open plan's summary for the decision model also carries the plan node's own sentence.
  // Round l (L134, flag EGDESK_MEMBRAIN_PLAN_QUESTION, default off): the plan question asks what the message is about (a change counts), not what it reports on.
  // Round l 5th pass (L138, flag EGDESK_MEMBRAIN_FACT_TARGETS, default off; only with the facts flag): the fact target question lists the things the person's records use, with where each sits.
  const factTargetsOn = () => { try { return factsOn() && (typeof factTargets === 'function' ? factTargets() : factTargets) === true } catch { return false } }
  // Round l 8th pass (L149, flag EGDESK_MEMBRAIN_CHANGE_FACT, default off; only with the facts flag, and for the create side also the replace flag): a changed value is kept as a fact; a same-composition present is not proposed.
  const changeFactOn = () => { try { return (typeof changeFact === 'function' ? changeFact() : changeFact) === true } catch { return false } }
  // Round m (L169, flag EGDESK_MEMBRAIN_NEW_THING, default off; only with the facts flag): a fact about a real thing the ontology does not have yet is proposed as 'a new thing + the fact'.
  const newThingOn = () => { try { return factsOn() && (typeof newThing === 'function' ? newThing() : newThing) === true } catch { return false } }
  // Round m (L182, flag EGDESK_MEMBRAIN_MULTI_THING, default off; only with the new-thing flag): a message that states facts about two or more real things is proposed as ONE 'several new things + the facts'.
  // Round m (L200, flag EGDESK_MEMBRAIN_GUIDE, default off; only with the facts flag): a guideline the person leaves is kept under its own name (a listed thing of that name, else a new thing).
  const guideOn = () => { try { return factsOn() && (typeof guide === 'function' ? guide() : guide) === true } catch { return false } }
  const researchOn = () => { try { return newThingOn() && (typeof research === 'function' ? research() : research) === true } catch { return false } }
  const multiThingOn = () => { try { return newThingOn() && (typeof multiThing === 'function' ? multiThing() : multiThing) === true } catch { return false } }
  // Round m (L169, flag EGDESK_MEMBRAIN_REMEMBER_PREV, default off; only with the facts or the create flag, and prevOf): "그렇게 알아둬" points at the answer before; its content is the source of the fact or the creation.
  // Round m (L183, flag EGDESK_MEMBRAIN_FACT_RECENT, default off; only with the facts flag): the fact judgment sees at most the last 2 earlier messages (300 characters, masked) to resolve pointing words. Plan and create judgments are unchanged.
  const factRecentOn = () => { try { return factsOn() && (typeof factRecent === 'function' ? factRecent() : factRecent) === true } catch { return false } }
  const rememberPrevOn = () => { try { return on() && (factsOn() || createOn()) && typeof prevOf === 'function' && (typeof rememberPrev === 'function' ? rememberPrev() : rememberPrev) === true } catch { return false } }
  const partialStepOn = () => { try { return on() && (typeof partialStep === 'function' ? partialStep() : partialStep) === true } catch { return false } }
  const planQuestionOn = () => { try { return on() && (typeof planQuestion === 'function' ? planQuestion() : planQuestion) === true } catch { return false } }
  // Round l 6th pass (L142, flag EGDESK_MEMBRAIN_STRUCTURE_QUESTION, default off): the part and replacement questions spell out which part a "X 말고 Y" message changes and where each part sits.
  const structureQuestionOn = () => { try { return on() && (typeof structureQuestion === 'function' ? structureQuestion() : structureQuestion) === true } catch { return false } }
  const planSummaryOn = () => { try { return on() && (typeof planSummary === 'function' ? planSummary() : planSummary) === true } catch { return false } }
  // Round m (L194, flag EGDESK_MEMBRAIN_SPLIT, default off; only with the ontology flag): see propose()
  const splitOn = () => { try { return on() && (typeof split === 'function' ? split() : split) === true } catch { return false } }
  // Round m (L206, flag EGDESK_MEMBRAIN_SPLIT_BATCH, default off; only with the split flag): the first-stage questions of all pieces go in ONE request (names carry the piece number, e.g. membrain_fact_kind#2); the flow of every piece is unchanged.
  const splitBatchOn = () => { try { return splitOn() && (typeof splitBatch === "function" ? splitBatch() : splitBatch) === true } catch { return false } }
  const pending = new Map()
  const jobs = new Map()
  const activeStore = async () => { try { return (typeof store === 'function' ? await store() : store) ?? null } catch { return null } }
  const trim = (map, max) => { while (map.size > max) map.delete(map.keys().next().value) }
  // Round l (L128): the person's earlier messages of the turn's own conversation (context for the subject/target judgment only); any failure is an empty list.
  // Exclude messages already verified as memory cancel/forbid control actions in autoAnswers (no keyword rules).
  const isMemoryControlEarlier = (conversationId, text) => {
    if (!conversationId || typeof text !== 'string') return false
    const clean = text.trim()
    if (!clean) return false
    const hit = autoAnswers.get(`${conversationId}/${sha(clean)}`)
    const status = hit?.answer?.status
    return status === 'reverted' || status === 'revert_failed' || status === 'forbid_failed' || hit?.answer?.reason === 'forbid_do_not_record' || SHARED_ANSWERS.has(hit?.answer?.reason)
  }
  const earlierOf = async (turn, self = '') => { if (typeof recentOf !== 'function') return []; const cid = turnOf(turn).conversationId; try { return cleanRecent((await recentOf(turn) ?? []).filter(item => typeof item !== 'string' || (item.trim() !== self && !isMemoryControlEarlier(cid, item)))) } catch { return [] } }
  // a sentence piece is judged with the whole message as the last piece of context (L194); without a whole message this is exactly earlierOf
  const earlierWith = async (turn, self, whole) => { const base = await earlierOf(turn, self); if (!whole) return base; return cleanRecent([...base.filter(item => typeof item !== 'string' || item.trim() !== whole), whole]) }
  // Round m (L216, only with the split and FACT_RECENT flags): a sentence piece's fact judgment gets the whole message and, after it, the last 2 earlier messages (the same ones a whole-message judgment gets). Otherwise exactly earlierWith.
  const factEarlierWith = async (turn, self, whole) => (whole && factRecentOn() ? (await earlierOf(turn, self)).filter(item => typeof item !== 'string' || item.trim() !== whole) : earlierWith(turn, self, whole))
  const turnOf = turn => ({ conversationId: String(turn?.conversationId ?? ''), runId: String(turn?.runId ?? ''), answerId: String(turn?.answerId ?? '') })

  // Round m (L194, EGDESK_MEMBRAIN_SPLIT): when the whole message is judged as no proposal and it has two or more sentences, each sentence (at most 3) is judged by the same flow, the whole message
  // only as context. The first proposal wins; its target is that sentence. One sentence, or a whole message already proposed: no extra call. Off: exactly proposeOne.
  const NO_SPLIT_REASONS = ['provider_fallback', 'bad_message', 'no_ontology']
  // With both judgments enabled, a partial or uncertain whole-plan reading may still yield a fact,
  // but neither a new snapshot nor a second transition judgment on an isolated sentence.
  const keepPlanOpen = plan => (plan.partial === true || (plan.status === 'uncertain' && plan.receipt?.useCase === 'timeline.transition'
    && (plan.receipt.plan?.state === 'accepted' || splitOn()))) && partialStepOn() && changeFactOn()
  async function proposeBase(args = {}) {
    const first = await proposeOne(args)
    if (!splitOn() || ['disabled', 'applied', 'proposal'].includes(first.status) || (first.status === 'skipped' && NO_SPLIT_REASONS.includes(first.reason))) return first
    if (keepPlanOpen(first) || first.reason === 'completion_or_fact' || first.reason === 'change_or_fact') return first
    const text = typeof args.message === 'string' ? args.message.trim() : ''
    const pieces = splitSentences(text)
    if (pieces.length < 2) return first
    let judged = 0
    // L206: with the batch flag the pieces' first-stage questions are asked together once; each piece then runs its own flow and takes its answers from that one response
    const batch = splitBatchOn() ? await prefetchPieces(args, text, pieces) : null
    const counts = extra => ({ pieces: pieces.length, judged, ...extra, ...(batch ? { batched: batch.receipt } : {}) })
    for (const [index, piece] of pieces.entries()) {
      if (resting()) break
      const found = await proposeOne({ message: piece, turn: args.turn, resolvedAgent: args.resolvedAgent, whole: text, ...(batch ? { via: batch.clientFor(index) } : {}) })
      judged += 1
      if (found.status === 'proposal' || found.status === 'applied') return { ...found, receipt: { ...(found.receipt ?? {}), split: counts({ proposed: found.status === 'proposal' }) } }
      if (found.reason === 'completion_or_fact' || found.reason === 'change_or_fact') return found
      if (found.status === 'skipped' && found.reason === 'provider_fallback') break
    }
    return { ...first, receipt: { ...(first.receipt ?? {}), split: counts({ proposed: false }) } }
  }

  // L206: a dry run of every piece with a client that records its questions and answers nothing (so no stage is passed and no proposal is made), then one real request holding them all.
  async function prefetchPieces(args, text, pieces) {
    const recorded = pieces.map(() => [])
    for (const [index, piece] of pieces.entries()) await proposeOne({ message: piece, turn: args.turn, resolvedAgent: args.resolvedAgent, whole: text, via: createProbeClient(recorded[index]) })
    const built = buildSplitBatch(recorded)
    if (!built) return { receipt: { calls: 0, questions: 0 }, clientFor: () => client }
    let result = null
    try { result = await client.decide({ input: built.request.input, questions: built.request.questions }) } catch { result = null }
    return { receipt: { calls: 1, questions: built.request.questions.length, ...(result ? {} : { failed: true }) }, clientFor: index => createReplayClient({ client, built, result, index }) }
  }

  async function proposeOne({ message, turn, resolvedAgent, whole = null, via = null } = {}) {
    const askClient = via ?? client // L206: a piece may be judged through a client that answers from one batched request; otherwise exactly the client
    if (!on()) return { status: 'disabled' }
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text || text.length > 4000) return { status: 'skipped', reason: 'bad_message' }
    if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
    const target = await activeStore()
    const graph = target ? target.readGraph() : null
    if (!graph) return { status: 'skipped', reason: 'no_ontology' }
    // Review (round j): the screen asks again for the last marked turn after every reload. A turn whose change is in the log and not
    // reverted is answered from the log: no decision call, no second confirmation of the same change (a 'change' leaves the plan open).
    // The same person's message is one report even when several Board Thread members answered it (each member run asks once): after the
    // decision model has named the plan, a kept change from that same message on that same plan is answered from the log as well. A short
    // sentence said again about another plan ('끝났어') still asks (second review).
    const asked = turnOf(turn)
    const said = sha(text)
    const agent = resolvedAgent !== undefined ? resolvedAgent : await whoAsked(turn)
    // an Agent-only record answers only that Agent's own repeat; it never stands in for a common change or another Agent's (round l)
    const log = (Array.isArray(graph.membrainLog) ? graph.membrainLog : []).filter(row => !row?.revertedAt && (row?.provenance?.scope !== 'agent' || (agent !== null && row.provenance.agentProfileId === agent.profileId)))
    const applied = asked.conversationId && asked.runId ? log.find(row => row?.provenance?.turn?.conversationId === asked.conversationId
      && row?.provenance?.turn?.runId === asked.runId) : null
    if (applied) return { status: 'applied', changeId: applied.changeId }
    // Round m (L222): 'the same message' = same text AND (same conversation, or the row was logged within BOARD_REPORT_WINDOW_MS). No id is shared by
    // Board Thread member runs (each has its own conversationId/runId/answerId; boardId/roomId are the room, shared by every day), so the time window stands in:
    // member answers arrive within minutes, an accidental same sentence on another day/conversation is judged anew. A row with no turn or no time, or a call with no turn, matches by text alone as before.
    const nowMs = (() => { try { const value = Number(now()); return Number.isFinite(value) ? value : Date.now() } catch { return Date.now() } })()
    const sameSay = row => {
      if (row?.provenance?.messageHash !== said) return false
      const rowConv = row?.provenance?.turn?.conversationId
      if (!asked.conversationId || !rowConv || String(rowConv) === asked.conversationId) return true
      const at = Date.parse(row?.at)
      return !Number.isFinite(at) || Math.abs(nowMs - at) <= BOARD_REPORT_WINDOW_MS
    }
    const sameReport = snapshotId => log.find(row => sameSay(row) && row?.snapshotId === snapshotId) || null
    // Round j (Main, iso run): with only its title and 'planned item' the decision model stayed unsure which plan a report was about.
    // Each open plan now also carries the labels its own snapshot holds, as the ontology wrote them (no rule picks anything here).
    const openItems = candidatesFromOntologyGraph(graph).filter(item => item.id.startsWith(SNAPSHOT_PREFIX) && item.timeSlice === 'planned')
      .map(item => item.summary ? item : { ...item, summary: planItemSummary(graph, item.id.slice(SNAPSHOT_PREFIX.length), { rich: planSummaryOn() }) })
    const planRecent = recentOn() || whole ? await earlierWith(turn, text, whole) : []
    const conflictFactPlan = factsOn() && changeFactOn() && conflictOn()
    let plan = await planTimelineTransition({ message: text, openItems, client: askClient, thresholds, ...(planRecent.length ? { recent: planRecent } : {}), ...(planQuestionOn() ? { planQuestion: true } : {}), ...(partialStepOn() ? { partialStep: true } : {}), ...(conflictFactPlan ? { conflictFact: true } : {}) })
    if (resting()) return { status: 'skipped', reason: 'provider_fallback' } // the main provider failed during this very turn
    let checked = null
    if (plan.status === 'needs_reasoning' && plan.item?.id?.startsWith(SNAPSHOT_PREFIX)) {
      const snapId = plan.item.id.slice(SNAPSHOT_PREFIX.length)
      const already = sameReport(snapId)
      if (already) return { status: 'applied', changeId: already.changeId }
      // A fact/setting/schedule correction about the same subject must not be intercepted as a
      // future-plan change merely because an open planned snapshot exists for that subject.
      if (conflictFactPlan) {
        checked = await planCompleteTarget({ graph, snapshotId: snapId, planTitle: plan.item.title, message: text, client: askClient, thresholds, recent: planRecent, richSummary: planSummaryOn(), checkChange: true })
        if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
        if (checked.status === 'rest') return { status: 'uncertain', reason: 'change_or_fact', receipt: { ...plan.receipt, completeTarget: checked.receipt } }
        if (checked.status === 'fact') plan = { status: 'none', receipt: { ...plan.receipt, completeTarget: checked.receipt } }
      }
      if (plan.status === 'needs_reasoning') {
        // the decision model chose 'changed': same confirmation flow, the text is rewritten in place after the person confirms
        // Round k (L76): the decision model also says what the plan's structure loses and gains (nothing is written yet)
        const changed = await planStructureChange({ graph, snapshotId: snapId, planTitle: plan.item.title, message: text, client: askClient, thresholds, ...(planRecent.length ? { recent: planRecent } : {}), ...(structureQuestionOn() ? { structureQuestion: true } : {}) })
        const structure = changed.status === 'structure' ? changed.structure : null
        // Round l (L117, flag EGDESK_MEMBRAIN_PLAN_TIME): a new time in the change message replaces the plan's time (only a dated answer; the Agent's private record changes no common plan)
        const timed = planTimeOn() && !agent ? await readChangeTime({ message: text, client: askClient, thresholds, sentAt: now() }) : null
        if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
        const changeTime = timed?.found ? timed.plannedTime : null
        const proposalId = `prop-${randomUUID()}`
        pending.set(proposalId, { proposalId, kind: 'change', snapshotId: snapId, title: plan.item.title, message: text, structure, ...(changeTime ? { plannedTime: changeTime } : {}),
          turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), messageHash: sha(text), createdAt: now(), confirmedJob: null, ...(agent ? { agent } : {}) })
        trim(pending, MAX_PENDING)
        const baseReceipt = checked ? { ...plan.receipt, completeTarget: checked.receipt } : plan.receipt
        return { status: 'proposal', proposalId, title: plan.item.title, kind: 'change', confirmText: scoped(MEMBRAIN_CHANGE_TEXT.confirm(plan.item.title, structure) + (changeTime ? MEMBRAIN_PAST_TEXT.planTimeChanged(planTimeSuffix(changeTime)) : ''), agent), ...(agent ? { scope: 'agent' } : {}), ...(changeTime ? { plannedTime: changeTime } : {}),
          ...(structure ? { structure: { from: structure.from, to: structure.to } } : {}), receipt: { ...(changed.receipt ? { ...baseReceipt, structure: changed.receipt } : baseReceipt), ...(timed ? { planTime: timed.receipt } : {}) } }
      }
    }
    // An automatic completion, or a possible correction of an existing visible fact, must not
    // bypass the fact judgment merely because the initial transition question picked completion.
    if (plan.proposal?.to === 'present' && completeCheckOn() && factsOn() && changeFactOn()
      && (autoOn() || graphForAgent(graph, agent?.profileId ?? null).nodes?.some(n => n?.type === 'fact'))) {
      const p = plan.proposal
      checked = await planCompleteTarget({ graph, snapshotId: p.itemId.slice(SNAPSHOT_PREFIX.length), planTitle: p.title, message: text, client: askClient, thresholds, recent: planRecent, richSummary: planSummaryOn(), checkValue: true, ...(structureQuestionOn() ? { structureQuestion: true } : {}) })
      if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
      if (checked.status === 'rest' || (agent && checked.status === 'structure')) return { status: 'uncertain', reason: 'completion_or_fact', receipt: { ...plan.receipt, completeTarget: checked.receipt } }
      if (checked.status === 'fact') plan = { status: 'none', receipt: { ...plan.receipt, completeTarget: checked.receipt } }
    }
    // Round m (L169): does the message only point at the answer before? Then that answer (masked, clipped) is what the fact / creation judgments read and what is recorded.
    let content = text, judged = text, fromAnswer = false, rememberReceipt = null
    if (checked?.status !== 'fact' && plan.status !== 'proposal' && rememberPrevOn() && ['none', 'uncertain', 'skipped'].includes(plan.status)) {
      let previous = ''
      try { previous = cleanPrev(await prevOf(turn)) } catch { previous = '' }
      if (previous) {
        const pointed = await askRememberPrev({ message: text, prev: previous, client: askClient, thresholds })
        if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
        rememberReceipt = pointed.receipt ?? null
        if (pointed.status === 'prev') { content = previous; judged = withPreviousAnswer(text, previous); fromAnswer = true }
      }
    }
    const keepOpen = keepPlanOpen(plan)
    const withPrev = receipt => (rememberReceipt && receipt ? { ...receipt, rememberPrev: rememberReceipt } : receipt)
    if (plan.status !== 'proposal' && factsOn() && ['none', 'uncertain', 'skipped'].includes(plan.status)) {
      // Round l (L114): not a report on an open plan. Is it a concrete fact about a listed thing? The Agent's turn reads the common layer and its own records only. Nothing is written here.
      // Said once more in the same conversation after it was corrected, the same sentence is a new statement, not a repeat of the old record (EGDESK_MEMBRAIN_CORRECTED_VALUES only).
      const replaced = row => conflictOn() && graph.correctedValues?.on === true && asked.conversationId && row.provenance?.turn?.conversationId === asked.conversationId
        && (row.added ?? []).some(item => item?.record?.type === 'fact' && graph.nodes.find(node => node?.id === item.key)?.supersededBy)
      const noted = log.find(row => sameSay(row) && row?.kind === 'fact_note' && !replaced(row))
      if (noted) return { status: 'applied', changeId: noted.changeId }
      const stateChangeFact = changeFactOn() && (newThingOn() || (autoOn() && partialStepOn() && completeCheckOn()))
      const broadFact = conflictOn() || stateChangeFact
      const found = await planFact({ graph: graphForAgent(graph, agent?.profileId ?? null), message: judged, client: askClient, thresholds, recent: await factEarlierWith(turn, text, whole), ...(whole && factRecentOn() ? { whole } : {}), ...(factTargetsOn() ? { focus: true } : {}), ...(changeFactOn() ? { changeFact: true } : {}), ...(stateChangeFact ? { stateChange: true } : {}), ...(broadFact ? { broadFact: true } : {}), ...(newThingOn() ? { newThing: true } : {}), ...(factRecentOn() ? { factRecent: true } : {}), ...(multiThingOn() ? { multiThing: true } : {}), ...(guideOn() ? { guide: true } : {}), ...(researchOn() ? { research: true } : {}), ...(agent ? { agentProfileId: agent.profileId } : {}) })
      if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
      // a fact was stated but could not be placed, or nobody could tell: its words may still correct something the memory holds
      if (correctionFirstOn() && (found.status === 'fallback' || (found.status === 'uncertain' && found.receipt?.kind?.state === 'accepted'))) correctionLog.unclear(asked.conversationId, whole ?? text)
      if (checked?.status === 'fact' && (found.status !== 'fact' || !['changed', 'fact'].includes(found.receipt?.kind?.value) || found.receipt.kind.state !== 'accepted')) return { status: 'uncertain', reason: checked.forChange ? 'change_or_fact' : 'completion_or_fact', receipt: plan.receipt }
      if (found.status === 'fact' || found.status === 'new_fact' || found.status === 'new_facts') {
        const isMulti = found.status === 'new_facts'
        const isNew = found.status === 'new_fact' || isMulti
        const isGuide = found.guide === true
        const proposalId = `prop-${randomUUID()}`
        pending.set(proposalId, { proposalId, kind: 'fact', ...(completeCheckOn() && changeFactOn() && found.receipt?.kind?.value === 'changed' ? { valueCorrection: true } : {}), aboutConceptId: isNew ? null : found.fact.conceptId, title: isNew ? null : found.fact.label, message: content, ...(isNew ? { newThing: true } : {}), ...(isGuide ? { guide: true } : {}), ...(isMulti ? { multi: { count: found.count, plus: found.plus === true, ...(factRecentOn() ? { recent: cleanFactRecent(await factEarlierWith(turn, text, whole)) } : {}) } } : {}), ...(fromAnswer ? { fromAnswer: true } : {}),
          turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), semanticHash: semanticGraphHash(graph), messageHash: sha(text), createdAt: now(), confirmedJob: null, ...(agent ? { agent } : {}) })
        trim(pending, MAX_PENDING)
        const sentence = isGuide ? guideConfirmText({ label: isNew ? null : found.fact.label, message: content, fromAnswer }) : isMulti ? multiFactConfirmText({ message: content, count: found.count, plus: found.plus === true, fromAnswer }) : isNew ? newFactConfirmText({ message: content, fromAnswer }) : fromAnswer ? prevFactConfirmText({ label: found.fact.label, message: content }) : factConfirmText({ label: found.fact.label, message: content })
        return { status: 'proposal', proposalId, kind: 'fact', title: isNew ? null : found.fact.label, ...(isNew ? { newThing: true } : {}), ...(isGuide ? { guide: true } : {}), ...(isMulti ? { multiCount: found.count } : {}), confirmText: scoped(sentence, agent), ...(agent ? { scope: 'agent' } : {}), receipt: withPrev(keepOpen || checked?.status === 'fact' ? { ...found.receipt, transition: plan.receipt } : found.receipt) }
      }
    }
    if (keepOpen) return { status: plan.status, ...(plan.partial ? { partial: true } : {}), receipt: plan.receipt }
    if (plan.status !== 'proposal' && createOn() && ['none', 'uncertain', 'skipped'].includes(plan.status)) {
      // Round l (L101): not a report on an open plan. Is it the present state or a plan of a real thing (a new subject, or a listed one)? Nothing is written here.
      const made = log.find(row => sameSay(row) && String(row?.kind).startsWith('create'))
      if (made) return { status: 'applied', changeId: made.changeId }
      const broadSubject = newThingOn() || conflictOn()
      const found = await planCreate({ graph: graphForAgent(graph, agent?.profileId ?? null), message: judged, client: askClient, thresholds, planTime: planTimeOn(), sentAt: now(), recent: await earlierWith(turn, text, whole), ...(pastOn() ? { past: true } : {}), ...(replaceOn() ? { replace: true } : {}), ...(subjectDetailOn() ? { subjectDetail: true } : {}), ...(changeFactOn() && replaceOn() ? { changeFact: true } : {}), ...(broadSubject ? { broadSubject: true } : {}) })
      if (found.status === 'create') {
        const { create } = found
        if (create.drop && resting()) delete create.drop // the other provider answers now: this judgment rests, everything is carried over as before
        const proposalId = `prop-${randomUUID()}`
        pending.set(proposalId, { proposalId, kind: 'create', mode: create.mode, subjectId: create.subjectId, subjectLabel: create.subjectLabel, hasPresent: create.hasPresent, message: content, ...(create.plannedTime ? { plannedTime: create.plannedTime } : {}), ...(create.pastTime ? { pastTime: create.pastTime } : {}), ...(create.continues ? { continues: create.continues } : {}), ...(create.drop ? { drop: create.drop } : {}),
          turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), messageHash: sha(text), createdAt: now(), confirmedJob: null })
        trim(pending, MAX_PENDING)
        return { status: 'proposal', proposalId, kind: 'create', title: create.subjectLabel ?? null, confirmText: createConfirmText(create), ...(create.drop ? { drop: { label: create.drop.label } } : {}), ...(create.plannedTime ? { plannedTime: create.plannedTime } : {}), ...(create.pastTime ? { pastTime: create.pastTime } : {}), receipt: withPrev(found.receipt) }
      }
      return { status: found.status, ...(found.reason ? { reason: found.reason } : {}), ...(found.receipt ? { receipt: withPrev(found.receipt) } : {}) }
    }
    if (plan.status !== 'proposal') return { status: plan.status, ...(plan.reason ? { reason: plan.reason } : {}), ...(plan.item ? { item: plan.item } : {}), ...(plan.receipt ? { receipt: plan.receipt } : {}) }
    const { proposal } = plan
    const already = sameReport(proposal.itemId.slice(SNAPSHOT_PREFIX.length))
    if (already) return { status: 'applied', changeId: already.changeId }
    const kind = proposal.to === 'present' ? 'complete' : 'cancel'
    // Round l (L129): does the completion speak of the plan's own parts, or of something else? Different and named: proposed as completed WITH the change; different but unsure: rested.
    if (!checked && kind === 'complete' && completeCheckOn()) {
      checked = await planCompleteTarget({ graph, snapshotId: proposal.itemId.slice(SNAPSHOT_PREFIX.length), planTitle: proposal.title, message: text, client: askClient, thresholds, ...(planRecent.length ? { recent: planRecent } : {}), ...(planSummaryOn() ? { richSummary: true } : {}), ...(structureQuestionOn() ? { structureQuestion: true } : {}) })
      if (resting()) return { status: 'skipped', reason: 'provider_fallback' }
      if (checked.status === 'rest' || (checked.status === 'structure' && agent)) return { status: 'uncertain', reason: 'complete_target', receipt: { ...plan.receipt, completeTarget: checked.receipt } }
    }
    const completeStructure = checked?.status === 'structure' ? checked.structure : null
    const proposalId = `prop-${randomUUID()}`
    pending.set(proposalId, { proposalId, kind, snapshotId: proposal.itemId.slice(SNAPSHOT_PREFIX.length), title: proposal.title, message: text, ...(completeStructure ? { structure: completeStructure } : {}),
      turn: turnOf(turn), graphHash: sha(JSON.stringify(graph)), messageHash: sha(text), createdAt: now(), confirmedJob: null, ...(agent ? { agent } : {}) })
    trim(pending, MAX_PENDING)
    return { status: 'proposal', proposalId, title: proposal.title, kind, confirmText: scoped(fixParticle(plan.confirmText, proposal.title) + (completeStructure ? MEMBRAIN_COMPLETE_TEXT.changed(completeStructure) : ''), agent), ...(agent ? { scope: 'agent' } : {}),
      ...(completeStructure ? { structure: { from: completeStructure.from, to: completeStructure.to } } : {}), receipt: checked ? { ...plan.receipt, completeTarget: checked.receipt } : plan.receipt }
  }

  const scoped = (sentence, agent) => (agent ? `${sentence} ${AGENT_SCOPE_TEXT.privateNote}` : sentence)
  const finishJob = (job, patch) => {
    if (job.status !== 'running') return job // as it ended first: one that was taken back stays so when its engine answers
    delete job.offer
    return Object.assign(job, patch, { finishedAt: now() })
  }
  const fail = (job, reason) => {
    if (job.status !== 'running') return job
    if (reason === 'memory_prohibited') { try { (failLog ?? console.info)('[qa-membrain] ' + JSON.stringify({ reason })) } catch { /* diagnostic only */ } }
    // MBUNSURE: a record that failed gives its offer back in the same step, so '기록하기' can be pressed again. What must not be remembered or was taken back is not offered again.
    const again = job.offer && reason !== 'memory_prohibited' && reason !== 'taken_back' ? job.offer : null
    if (again) holdOffer(again.token, again)
    return finishJob(job, { status: 'failed', reason, ...(again ? { retry: true } : {}) })
  }

  async function run(job, entry, turn) {
    const target = await activeStore()
    if (!target) return fail(job, 'store_unavailable')
    // Round n (flag EGDESK_MEMBRAIN_AUTO only): a finished automatic record carries its receipt line, made of what the change-log row stored
    const finish = (doneJob, patch) => {
      if (entry.auto !== true || patch?.status !== 'done' || !patch.changeId) return finishJob(doneJob, patch)
      let line = null
      let detail = ''
      let shownValue = '' // lane RCPTVALUE
      try { const row = target.changeLog().find(item => item?.changeId === patch.changeId); if (row) { const liveGraph = target.readGraph(); line = conflictReceiptText(row, summaryOfRow(row, liveGraph)) ?? MEMBRAIN_AUTO_TEXT.recorded(summaryOfRow(row, liveGraph)); detail = recordDetail(row, { graph: liveGraph }); if (receiptValueOn() && !row.revertedAt) shownValue = recordValue(row, { summary: line }) } } catch { line = null }
      return finishJob(doneJob, line ? { ...patch, receiptText: line, ...(detail ? { receiptDetail: detail } : {}), ...(shownValue ? { receiptValue: shownValue } : {}) } : patch)
    }
    // The one way into the store: a record the person took back while it was being made (maybeCorrect) is not written any more.
    const write = (how, input) => { if (job.status !== 'running') throw Object.assign(new Error('Taken back before it was written'), { code: 'TAKEN_BACK' }); return target[how](input) }
    let graph
    try { graph = target.readGraph() } catch { return fail(job, 'store_unreadable') }
    if (!graph) return fail(job, 'no_ontology')
    let expectedGraphHash = entry.graphHash
    const refreshIfObservationOnly = () => {
      const current = target.readGraph()
      if (!current) return false
      const currentHash = sha(JSON.stringify(current))
      if (currentHash === expectedGraphHash) return true
      if (entry.kind === 'fact' && entry.semanticHash && semanticGraphHash(current) === entry.semanticHash) {
        graph = current
        expectedGraphHash = currentHash
        return true
      }
      return false
    }
    if (sha(JSON.stringify(graph)) !== expectedGraphHash && !refreshIfObservationOnly()) return fail(job, 'ontology_changed')
    const provenance = { confirmationId: job.confirmationId, proposalId: entry.proposalId, confirmedAt: job.startedAt, turn, messageHash: entry.messageHash, source: 'membrain', ...(entry.auto ? { auto: true, ...(entry.kept ? { kept: true } : {}), ...(entry.autoSummary ? { autoSummary: entry.autoSummary } : {}) } : {}), ...screenProvenance(entry.message, turn) }
    // Round l: an Agent's report is that Agent's own record unless the person chose 'common' (entry.writeScope)
    const privateTo = entry.agent && entry.writeScope !== 'common' ? entry.agent : null
    let body, structureWrite = null, structureChange = null
    // one private engine turn with its own deadline → { raw } | { reason }
    const ask = async prompt => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()
      let raw = null
      try { raw = await writeText({ prompt, turn, signal: controller.signal }) }
      catch { return { reason: controller.signal.aborted ? 'engine_timeout' : 'engine_failed' } } finally { clearTimeout(timer) }
      return raw === null || raw === undefined ? { reason: controller.signal.aborted ? 'engine_timeout' : 'engine_unavailable' } : { raw }
    }
    if (entry.kind === 'fact') {
      // Round l (L114): no engine turn; the person's words are kept verbatim as a fact node about the listed thing (the Agent's own record unless 'common' was chosen)
      if (!factsOn()) return fail(job, 'disabled')
      if (entry.multi) {
        // Round m (L182): the engine names the things and one fact line each; a name the graph already has is that thing; everything is one change (one revert removes it all)
        if (!newThingOn() || !multiThingOn()) return fail(job, 'disabled')
        const named = await ask(multiThingPrompt({ message: entry.message, count: entry.multi.count, maxChars: MAX_CONCEPT_NAME, ...(factRecentOn() ? { earlier: entry.multi.recent ?? [], known: recordedFactNames(graphForAgent(graph, privateTo?.profileId ?? null), { agentProfileId: privateTo?.profileId ?? null }) } : {}) }))
        if (!('raw' in named)) return fail(job, named.reason)
        const read = readMultiThings(named.raw, { checkName: raw => checkConceptName(raw) })
        if (!read.things) return fail(job, read.reason)
        const pool = conceptPool(graph, { limit: 100000, agentProfileId: privateTo?.profileId ?? null })
        const nodesById = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).map(node => [node?.id, node]))
        const orderedPool = privateTo ? [...pool.filter(item => scopeAgentOf(nodesById.get(item.id)) === privateTo.profileId), ...pool.filter(item => scopeAgentOf(nodesById.get(item.id)) !== privateTo.profileId)] : pool
        const findSameConcept = (rawName) => {
          const exact = rawName.trim().toLowerCase()
          const hitExact = orderedPool.find(item => item.label.trim().toLowerCase() === exact)
          if (hitExact) return hitExact
          const normWant = normalizeSubjectKey(rawName)
          if (!normWant) return null
          return orderedPool.find(item => {
            if (normalizeSubjectKey(item.label) === normWant) return true
            const rawNode = nodesById.get(item.id)
            return Array.isArray(rawNode?.aliases) && rawNode.aliases.some(alias => normalizeSubjectKey(alias) === normWant)
          }) || null
        }
        const privateName = privateTo ? (privateTo.label ?? AGENT_SCOPE_TEXT.unknownAgent) : null
        const items = [], usedIds = new Set()
        for (const thing of read.things) {
          const same = findSameConcept(thing.name)
          if (same && usedIds.has(same.id)) continue
          if (same) usedIds.add(same.id)
          const label = privateTo ? AGENT_SCOPE_TEXT.noteLabel(MEMBRAIN_FACT_TEXT.label(thing.name), privateName) : MEMBRAIN_FACT_TEXT.label(thing.name)
          items.push({ ...(same ? { aboutConceptId: same.id } : { newConcept: { label: thing.name, body: `# ${thing.name}\n\n${MEMBRAIN_NEW_THING_TEXT.thingBody(thing.name)}` } }), label, text: thing.fact })
        }
        try {
          refreshIfObservationOnly()
          const done = write('applyFactNotes', { things: items, said: entry.message, ...(privateTo ? { scope: { agentProfileId: privateTo.profileId, agentLabel: privateTo.label } } : {}), provenance, expectedGraphHash })
          const created = Number.isInteger(done.createdCount) ? done.createdCount : 0
          return finish(job, { status: 'done', changeId: done.changeId, doneText: MULTI_THING_TEXT.done(created, Math.max(0, items.length - created - (done.skippedCount ?? 0))), ...(privateTo ? { scope: 'agent' } : {}) })
        } catch (error) { return fail(job, typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'write_failed') }
      }
      let aboutId = entry.aboutConceptId, newConcept
      let about = entry.newThing ? null : graph.nodes.find(node => node.id === aboutId)
      if (entry.guide && !guideOn()) return fail(job, 'disabled')
      if (entry.newThing) {
        // Round m (L169): the engine names the thing (one short line); a name the graph already has is that thing (the fact is attached to it, nothing new is made)
        if (!entry.guide && !newThingOn()) return fail(job, 'disabled')
        const named = await ask(entry.guide ? guideNamePrompt({ message: entry.message, maxChars: MAX_CONCEPT_NAME }) : newThingNamePrompt({ message: entry.message, maxChars: MAX_CONCEPT_NAME }))
        if (!('raw' in named)) return fail(job, named.reason)
        const checkedName = checkConceptName(named.raw)
        if (!checkedName.name) return fail(job, checkedName.reason)
        const poolAll = conceptPool(graph, { limit: 100000, agentProfileId: privateTo?.profileId ?? null })
        const nodesByIdAll = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).map(node => [node?.id, node]))
        const orderedPoolAll = privateTo ? [...poolAll.filter(item => scopeAgentOf(nodesByIdAll.get(item.id)) === privateTo.profileId), ...poolAll.filter(item => scopeAgentOf(nodesByIdAll.get(item.id)) !== privateTo.profileId)] : poolAll
        const exactWant = checkedName.name.trim().toLowerCase()
        const normWant = normalizeSubjectKey(checkedName.name)
        const same = orderedPoolAll.find(item => item.label.trim().toLowerCase() === exactWant)
          || (normWant ? orderedPoolAll.find(item => {
            if (normalizeSubjectKey(item.label) === normWant) return true
            const rawNode = nodesByIdAll.get(item.id)
            return Array.isArray(rawNode?.aliases) && rawNode.aliases.some(alias => normalizeSubjectKey(alias) === normWant)
          }) : null)
        if (same) { aboutId = same.id; about = graph.nodes.find(node => node.id === same.id) }
        else { about = { id: null, label: checkedName.name }; newConcept = { label: checkedName.name, body: `# ${checkedName.name}\n\n${(entry.guide ? MEMBRAIN_GUIDE_TEXT : MEMBRAIN_NEW_THING_TEXT).thingBody(checkedName.name)}` } }
      } else if (about && about.scope != null && !privateTo) {
        const commonPool = conceptPool(graph, { limit: 100000 })
        const nodesByIdCommon = new Map((Array.isArray(graph?.nodes) ? graph.nodes : []).map(node => [node?.id, node]))
        const promotedLabel = typeof about.label === 'string' && about.label.trim() ? about.label.trim() : about.id
        const exactWant = promotedLabel.toLowerCase()
        const normWant = normalizeSubjectKey(promotedLabel)
        const commonMatch = commonPool.find(item => item.label.trim().toLowerCase() === exactWant)
          || (normWant ? commonPool.find(item => {
            if (normalizeSubjectKey(item.label) === normWant) return true
            const rawNode = nodesByIdCommon.get(item.id)
            return Array.isArray(rawNode?.aliases) && rawNode.aliases.some(alias => normalizeSubjectKey(alias) === normWant)
          }) : null)
        if (commonMatch) { aboutId = commonMatch.id; about = graph.nodes.find(node => node.id === commonMatch.id) }
        else { aboutId = null; about = { id: null, label: promotedLabel }; newConcept = { label: promotedLabel, body: `# ${promotedLabel}\n\n${(entry.guide ? MEMBRAIN_GUIDE_TEXT : MEMBRAIN_NEW_THING_TEXT).thingBody(promotedLabel)}` } }
      }
      if (!about) return fail(job, 'concept_missing')
      const name = privateTo ? (privateTo.label ?? AGENT_SCOPE_TEXT.unknownAgent) : null
      const factLabelText = entry.guide ? MEMBRAIN_GUIDE_TEXT.label : MEMBRAIN_FACT_TEXT.label
      const label = privateTo ? AGENT_SCOPE_TEXT.noteLabel(factLabelText(about.label || about.id), name) : factLabelText(about.label || about.id)
      try {
        let splitDisplayFact = null, splitEvidence = null
        if (factSplitOn() && !entry.guide) {
          const splitRaw = await ask(factStatementPrompt({ message: entry.message, targetLabel: about.label || about.id || '' }))
          if ('raw' in splitRaw) {
            const splitRead = readFactStatement(splitRaw.raw, { message: entry.message })
            if (splitRead.displayFact && splitRead.evidenceSpan) {
              splitDisplayFact = splitRead.displayFact
              splitEvidence = [{ turnId: turn?.runId || null, start: splitRead.evidenceSpan.start, end: splitRead.evidenceSpan.end, quote: splitRead.evidenceSpan.quote, mood: 'statement' }]
            }
          }
        }
        // lane ONTOLABEL (automatic records only): the closed values of this record's judgment go into the row's provenance: the kind the decision model chose and whether this write makes the thing
        const judged = entry.auto === true ? judgedOf({ kind: entry.judgedKind, thing: newConcept ? 'new' : 'listed' }) : null
        // Round o (lane ONTOCONFLICT): only an automatic write about a listed thing that already has a current recorded value asks (one decision call); 'add' writes exactly as before
        const planned = conflictOn() && entry.auto === true && !newConcept && aboutId ? await planConflict({ graph, aboutId, scope: privateTo, message: entry.message, client, thresholds, timeoutMs }) : null
        if (entry.valueCorrection && planned?.receipt && (planned.receipt.state !== 'accepted' || !['add', ...CONFLICT_MODES].includes(planned.receipt.value))) return fail(job, 'uncertain')
        const marked = planned && CONFLICT_MODES.includes(planned.mode) && Array.isArray(planned.priors) && planned.priors.length > 0
        if (marked && planned.mode === 'replace' && correctionFirstOn()) correctionLog.replaces(turn.conversationId, entry.message.trim(), planned.priors.map(item => item.id)) // should the write below fail, what it replaces is known
        const baseWritten = judged ? { ...provenance, judged } : provenance
        const written = splitEvidence ? { ...baseWritten, evidence: splitEvidence } : baseWritten
        refreshIfObservationOnly()
        const done = write('applyFactNote', { ...(newConcept ? { newConcept } : { aboutConceptId: aboutId }), label, text: entry.message, said: entry.message, ...(splitDisplayFact ? { displayFact: splitDisplayFact } : {}), ...(privateTo ? { scope: { agentProfileId: privateTo.profileId, agentLabel: privateTo.label } } : {}), provenance: marked ? { ...written, conflict: planned.mode } : written, expectedGraphHash,
          ...(marked ? { conflict: { mode: planned.mode, priors: planned.priors.map(item => ({ id: item.id, source: item.source })) } } : {}) })
        return finish(job, { status: 'done', changeId: done.changeId, ...(privateTo ? { scope: 'agent' } : {}) })
      } catch (error) { return fail(job, typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'write_failed') }
    }
    if (entry.kind === 'create') {
      // Round l (L101): the engine names the subject and the parts and writes a short page; the host checks the fixed JSON; the store writes one transaction.
      if (!createOn()) return fail(job, 'disabled')
      const existing = entry.subjectId ? subjectsOfGraph(graph).find(item => item.subjectId === entry.subjectId) : null
      if (entry.subjectId && !existing) return fail(job, 'subject_missing')
      const pool = conceptPool(graph)
      let base = null, removed = []
      if (existing && entry.mode === 'present') {
        const old = graph.snapshots.find(item => item.subjectId === entry.subjectId && item.timeSlice === 'present')
        const doc = old && graph.nodes.find(node => node.id === old.id)
        if (old && doc) base = { body: doc.body, parts: graph.occurrences.filter(item => item.snapshotId === old.snapshotId && item.parentRef != null).map(item => item.label || item.conceptId) }
        // Round l 6th pass (L141): the part the person said is gone (and what sits below it) is not offered to the engine as current
        if (base && entry.drop && replaceOn()) {
          const same = graph.occurrences.filter(item => item.snapshotId === old.snapshotId)
          if (same.some(item => item.refId === entry.drop.refId && item.parentRef != null)) {
            const gone = new Set(partWithBelow(same, entry.drop.refId))
            removed = same.filter(item => gone.has(item.refId)).map(item => item.label || item.conceptId)
            base = { ...base, parts: same.filter(item => item.parentRef != null && !gone.has(item.refId)).map(item => item.label || item.conceptId) }
          }
        }
      }
      if (entry.mode === 'past' && !pastOn()) return fail(job, 'disabled')
      const withTime = (planTimeOn() && entry.mode === 'plan' && Boolean(entry.plannedTime)) || (entry.mode === 'past' && Boolean(entry.pastTime))
      const written = await ask(createPrompt({ message: entry.message, mode: entry.mode, existing, pool, base, withTime: withTime, ...(removed.length ? { removed } : {}) }))
      if (!('raw' in written)) return fail(job, written.reason)
      const withDetail = entry.auto === true && autoOn() && (typeof failLine === 'function' ? failLine() : failLine) === true
      const checked = checkCreateDraft(written.raw, { withDetail, allowEmptyComponents: !existing && entry.mode === 'plan' && planNoPartsOn(), existing: Boolean(existing), pool, takenSubjectLabels: subjectsOfGraph(graph).map(item => item.label), withTime, message: entry.message, requireComponents: entry.mode === 'past' })
      if (!checked.draft) {
        if (checked.reasonDetail) {
          job.reasonDetail = checked.reasonDetail
          try { failLog?.('[qa-membrain] ' + JSON.stringify({ jobId: job.jobId, kind: job.kind, reason: checked.reason, detail: checked.reasonDetail })) } catch { /* diagnostic only */ }
        }
        return fail(job, checked.reason)
      }
      try {
        const done = write('applySnapshotCreate', { ...createWrite({ mode: entry.mode, subjectId: entry.subjectId, subjectLabel: entry.subjectLabel, draft: checked.draft, plannedTime: withTime && entry.mode === 'plan' ? entry.plannedTime : null, pastTime: withTime && entry.mode === 'past' ? entry.pastTime : null, ...(removed.length ? { drop: entry.drop } : {}) }), provenance, expectedGraphHash: entry.graphHash })
        return finish(job, { status: 'done', changeId: done.changeId })
      } catch (error) { return fail(job, typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'write_failed') }
    }
    if (entry.kind === 'complete' || entry.kind === 'change') {
      const planned = graph.snapshots.find(item => item.snapshotId === entry.snapshotId)
      const current = planned && graph.snapshots.find(item => item.subjectId === planned.subjectId && item.timeSlice === 'present')
      const change = entry.kind === 'change'
      const doc = id => graph.nodes.find(node => node.id === id)
      if (!planned || (!current && !change) || !doc(planned.id) || (!change && !doc(current.id))) return fail(job, 'snapshot_missing')
      if ((change || entry.kind === 'complete') && entry.structure && !privateTo) {
        const { structure } = entry
        let toLabel = structure.to
        if (structure.toConceptId === null) {
          // a concept the graph does not have yet: the engine names it first (short, one line), the store creates the node with the text
          const named = await ask(conceptNamePrompt({ message: entry.message, planTitle: planned.label, planBody: doc(planned.id).body, from: structure.from }))
          if (!('raw' in named)) return fail(job, named.reason)
          const name = checkConceptName(named.raw, { notName: structure.from })
          if (!name.name) return fail(job, name.reason)
          toLabel = name.name
          structureWrite = { refId: structure.refId, newConcept: { label: name.name, body: `# ${name.name}\n\n${MEMBRAIN_CHANGE_TEXT.conceptBody({ planTitle: planned.label, from: structure.from })}` } }
        } else structureWrite = { refId: structure.refId, toConceptId: structure.toConceptId }
        structureChange = { from: structure.from, to: toLabel }
      }
      const written = await ask(narrativePrompt({ message: entry.message, plannedTitle: planned.label, plannedBody: doc(planned.id).body, currentTitle: current?.label ?? '', currentBody: current && doc(current.id) ? doc(current.id).body : '', kind: entry.kind, structureChange }))
      if (!('raw' in written)) return fail(job, written.reason)
      const checked = checkNarrative(written.raw)
      if (!checked.text) return fail(job, checked.reason)
      body = checked.text
    }
    try {
      if (privateTo) {
        const plan = graph.snapshots.find(item => item.snapshotId === entry.snapshotId)
        if (!plan) return fail(job, 'snapshot_missing')
        const name = privateTo.label ?? AGENT_SCOPE_TEXT.unknownAgent
        const noted = write('applyAgentNote', { agentProfileId: privateTo.profileId, agentLabel: privateTo.label, snapshotId: entry.snapshotId, kind: entry.kind,
          label: AGENT_SCOPE_TEXT.noteLabel(entry.title, name), body: body ?? AGENT_SCOPE_TEXT.cancelBody(entry.title), provenance, expectedGraphHash: entry.graphHash })
        return finish(job, { status: 'done', changeId: noted.changeId, scope: 'agent' })
      }
      const done = write('applySnapshotTransition', { kind: entry.kind, snapshotId: entry.snapshotId, ...(structureWrite ? { structure: structureWrite } : {}), ...(planTimeOn() && entry.kind === 'change' && entry.plannedTime ? { plannedTime: entry.plannedTime } : {}), ...(body !== undefined ? { body } : {}), provenance, expectedGraphHash: entry.graphHash })
      return finish(job, { status: 'done', changeId: done.changeId })
    } catch (error) { return fail(job, typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'write_failed') }
  }

  /** The person confirmed the proposal. Returns at once; the work runs in the background and is read back with job(). */
  function confirm({ proposalId, turn, scope } = {}) {
    if (!on()) return { status: 'disabled' }
    const entry = pending.get(proposalId)
    if (!entry) return { status: 'unknown_proposal' }
    // Review (round j): a confirmation for another conversation than the one the proposal came from does not run that conversation's engine or expose its jobId.
    const given = turnOf(turn)
    const ownerConvId = entry.turn.conversationId || entry.turnUsed?.conversationId || ''
    if (given.conversationId && ownerConvId && given.conversationId !== ownerConvId) return { status: 'turn_mismatch' }
    if (entry.confirmedJob) return { status: 'running', jobId: entry.confirmedJob }
    if (now() - entry.createdAt > PROPOSAL_TTL_MS) { pending.delete(proposalId); return { status: 'expired' } }
    const jobId = `job-${randomUUID()}`
    const job = { jobId, status: 'running', proposalId, kind: entry.kind, confirmationId: `conf-${randomUUID()}`, startedAt: new Date(now()).toISOString() }
    entry.confirmedJob = jobId
    entry.writeScope = entry.agent && scope === 'common' ? 'common' : entry.agent ? 'agent' : 'common'
    if (entry.agent) job.scope = entry.writeScope
    jobs.set(jobId, job); trim(jobs, MAX_JOBS)
    // the confirming turn's identity wins; the proposal's own turn is the fallback
    const useTurn = given.conversationId ? given : entry.turn
    entry.turnUsed = useTurn
    const promise = run(job, entry, useTurn).catch(() => fail(job, 'job_crashed')).finally(() => { jobPromises.delete(jobId) })
    jobPromises.set(jobId, promise)
    return { status: 'running', jobId }
  }

  // Flag EGDESK_MEMBRAIN_AUTO (default off: propose is exactly proposeBase). A proposal is confirmed at once through confirm() (same job, hash check, log, revert; provenance.auto = true);
  // the answer carries the receipt line. For the next AUTO_CORRECTION_TURNS human messages of that conversation one decision question asks whether the message cancels or corrects the record.
  const autoOn = () => { try { return on() && (typeof auto === 'function' ? auto() : auto) === true } catch { return false } }
  // Round o (lane ONTOCONFLICT, flag EGDESK_MEMBRAIN_CONFLICT, default off; only with the AUTO flag): an automatic fact about a thing that already has a recorded value asks one question (replace / add / conflict).
  const conflictOn = () => { try { return autoOn() && (typeof conflict === 'function' ? conflict() : conflict) === true } catch { return false } }
  // Flag EGDESK_MEMBRAIN_CORRECTION_FIRST (default off; only with the AUTO flag): the messages of each conversation whose record is not finished, so the next answer can start from the person's words.
  const correctionFirstOn = () => { try { return autoOn() && (typeof correctionFirst === 'function' ? correctionFirst() : correctionFirst) === true } catch { return false } }
  const correctionLog = createCorrectionLog({ now: () => { const at = Number(now()); return Number.isFinite(at) ? at : Date.now() } })
  const jobPromises = new Map() // jobId → in-flight run promise (awaited briefly on immediate cancel)
  const autoLog = new Map() // conversationId → { jobId, title, kind, message, hash, seen: Set, turns }
  const autoAnswers = new Map() // `${conversationId}/${hash}` → the answer already given to a cancelling/forbidding message (a reload asks again)
  const pendingCorrections = new Map() // `${conversationId}/${hash}` → AUTO_CORRECT revert executed pre-turn, waiting for proposeBase
  const pendingSharedForbid = new Map() // conversationId → the question about the memory everyone reads that waits for the next message: { factIds, aboutLabel, agentProfileId, requestId, hash, expiresAt }. Never the value.
  const forbidSeen = new Map() // `${conversationId || ''}/${hash}` → true once membrain_forbid_intent was already judged for this turn
  async function waitJobReady(jobId, from = performance.now()) { // from: when the wait counts from
    const inflight = jobPromises.get(jobId)
    if (!inflight) return
    const waitMs = Math.max(0, Math.min(Number.isFinite(timeoutMs) ? timeoutMs : 1500, 1500) - (performance.now() - from))
    let timer = null
    try {
      await Promise.race([inflight, new Promise(resolve => { timer = setTimeout(resolve, waitMs); timer.unref?.() })])
    } finally { if (timer) clearTimeout(timer) }
  }
  async function resolveRecordDetails(record, changeId) {
    let title = record?.title || null
    let summary = title || ''
    try {
      const target = await activeStore()
      const graph = target ? target.readGraph() : null
      const row = graph?.membrainLog?.find(item => item?.changeId === changeId) ?? null
      if (row) {
        if (!title && Array.isArray(row.added)) {
          const madeConcept = row.added.find(item => item?.collection === 'nodes' && item.record && item.record.type !== 'fact')?.record
          if (typeof madeConcept?.label === 'string' && madeConcept.label.trim()) title = madeConcept.label.trim()
          else {
            const factNode = row.added.find(item => item?.collection === 'nodes' && item.record?.type === 'fact')?.record
            const about = factNode?.about ? graph?.nodes?.find(n => n?.id === factNode.about) : null
            if (typeof about?.label === 'string' && about.label.trim()) title = about.label.trim()
          }
        }
        summary = summaryOfRow(row, graph) || title || ''
      }
    } catch { /* fallback to record.title */ }
    return { title, summary }
  }
  async function revertById(changeId) {
    const target = await activeStore()
    if (!target || !changeId) return { ok: false, reason: 'store_unavailable' }
    try {
      const result = target.revertChange(changeId, { provenance: { source: 'membrain-revert', revertedAt: new Date(now()).toISOString() } })
      return { ok: true, result }
    } catch (error) {
      return { ok: false, reason: typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'revert_failed' }
    }
  }
  function cacheMemoryAnswer(conversationId, hash, answer, requestId = null, onBound = null) {
    const save = id => { autoAnswers.set(`${id}/${hash}`, { answer, requestId }); trim(autoAnswers, MAX_PENDING) }
    if (conversationId) save(conversationId); else onBound?.(save)
  }
  function cachedMemoryAnswer(conversationId, hash, { requestId = null, retryFailed = false } = {}) {
    const entry = conversationId && autoAnswers.get(`${conversationId}/${hash}`)
    if (!entry || (retryFailed && requestId && entry.requestId && entry.requestId !== requestId)) return null
    return entry.answer
  }
  // The runs of this conversation. None when they cannot be read: then no answer is known to have asked anything.
  const runsIn = conversationId => { try { const runs = runsOf?.(conversationId); return Array.isArray(runs) ? runs : [] } catch { return [] } }
  // An Agent's own memory was forgotten or taken back, and the memory everyone reads holds the same value on its own: that one stays, and the person is asked. Only the reading before the
  // turn asks (after the answer nobody could), and only their very next message to that Agent answers; whatever else it says, the question is over.
  function askAboutShared(args, { factIds, aboutLabel, hash }) {
    const conversationId = turnOf(args.turn).conversationId
    if (!conversationId && typeof args.onBound !== 'function') return false
    const entry = { factIds, aboutLabel, agentProfileId: args.agent.profileId, requestId: args.requestId ?? null, askedBy: args.requestId ?? null, hash, expiresAt: now() + SHARED_FORBID_TTL_MS } // askedBy: the message whose answer asks
    const save = id => { pendingSharedForbid.delete(id); pendingSharedForbid.set(id, entry); trim(pendingSharedForbid, MAX_PENDING) }
    if (conversationId) save(conversationId); else args.onBound(save)
    return true
  }
  function takeSharedForbid(args) {
    for (const [id, entry] of pendingSharedForbid) if (entry.expiresAt <= now()) pendingSharedForbid.delete(id)
    const conversationId = turnOf(args.turn).conversationId, waiting = pendingSharedForbid.get(conversationId)
    if (!waiting) return null
    // the request itself again, sent or typed to the same Agent (its answer may never have come): not a yes, the person is asked again, by the answer to this one
    if (waiting.hash === sha(String(args.message ?? '').trim()) && args.agent?.profileId === waiting.agentProfileId) {
      waiting.expiresAt = now() + SHARED_FORBID_TTL_MS
      if (args.requestId) waiting.askedBy = args.requestId
      return { ...waiting, again: true }
    }
    pendingSharedForbid.delete(conversationId)
    return waiting
  }
  // null: not an answer (the message is read as any other). { unclear }: it may have been one, nothing was done. When the answer before did not ask (it failed, was stopped, left the question out),
  // a yes removes nothing and is told so; any other message had nothing to do with a question the person never saw.
  async function maybeSharedForbidFollowup(args, waiting) {
    if (!waiting || waiting.again || !scopeOn() || args.agent?.profileId !== waiting.agentProfileId) return null
    const asked = resting() ? { status: 'fallback' } : await askSharedForbidFollowup({ message: args.message, aboutLabel: waiting.aboutLabel, client, thresholds })
    const out = { action: 'forbid', summary: waiting.aboutLabel, receipt: asked.receipt }
    const wasAsked = Boolean(waiting.askedBy) && runsIn(turnOf(args.turn).conversationId).some(run => run?.requestId === waiting.askedBy && askedSharedForbid(run))
    if (!wasAsked) return asked.status === SHARED_FORBID_DELETE ? { ...out, unclear: true } : null
    if (asked.status === SHARED_FORBID_OTHER) return null
    if (asked.status === SHARED_FORBID_KEEP) return { ...out, verdict: 'shared_kept' }
    if (asked.status !== SHARED_FORBID_DELETE) return { ...out, unclear: true }
    const target = await activeStore()
    if (!target || typeof target.applyMemoryForbid !== 'function') return { ...out, verdict: 'forbid_failed', reason: 'store_unavailable' }
    try {
      let done = null
      // Removed or corrected since it was asked: not what the person said yes to any more. Read once: the first one forgotten hides another of the same words from the readers, and that one must go too.
      for (const factId of standingCommonFactIds(target.readGraph(), waiting.factIds)) {
        done = target.applyMemoryForbid({ factId, scope: null, provenance: { turn: turnOf(args.turn), confirmedByPerson: true, sharedForbidConfirmed: true } })
      }
      return done ? { ...out, verdict: 'forbidden', changeId: done.changeId, targetId: done.targetId } : { ...out, verdict: 'shared_gone' }
    } catch (error) {
      return { ...out, verdict: 'forbid_failed', reason: typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'forbid_failed' }
    }
  }
  // "네" is said again and again: what it did stands for that one message only, not for a later one with the same words.
  // The reading after the answer knows only its run: the run says which message it answered. (Without runsOf the first run that asks is taken for it.)
  function dropOldSharedAnswer(conversationId, hash, { requestId = null, runId = null }) {
    const key = `${conversationId}/${hash}`, entry = autoAnswers.get(key)
    if (!entry?.shared) return
    const known = typeof runsOf === 'function', of = requestId ?? (known && runId !== null ? runsIn(conversationId).find(run => run?.runId === runId)?.requestId : null)
    if (of ? entry.requestId !== of : known || runId === null || (entry.runId ??= runId) !== runId) autoAnswers.delete(key)
  }
  // Before the answer, right after a record this message could take back: whether the message asks to forget is read beside the question about that record, and the record goes on being written
  // meanwhile. An ordinary message then waits for one reading instead of one after another; each has its whole time, and only a message that takes something back waits for the record (ready, counted from here). null: nothing to put side by side.
  // The question about forgetting is not cut off when the record is taken back first: it was sent and is paid for either way, nothing reads its answer, and it ends by itself; cutting it would only close a connection the next questions can use again.
  function readBeside(args, hash, correctId) { // correctId: the message maybeCorrect is asked as
    const conversationId = turnOf(args.turn).conversationId, key = `${conversationId}/${hash}`, record = autoLog.get(conversationId)
    if (!client || !record || record.hash === hash || record.seen.has(hash) || resting() || pendingCorrections.has(key) || forbidWasRead(key, args.requestId ?? null, true)) return null
    if ([args.requestId, correctId].some(id => cachedMemoryAnswer(conversationId, hash, { requestId: id ?? null, retryFailed: true }))) return null
    const from = performance.now()
    return { intent: askForbidIntent({ message: args.message, client, thresholds }), ready: () => waitJobReady(record.jobId, from) }
  }
  const forbidWasRead = (key, reqId, retryFailed) => { const seen = forbidSeen.get(key); return Boolean(seen) && (!retryFailed || !reqId || seen === reqId) }
  // A correction is not a cancellation. With fact replacement enabled, preserve the source
  // until the fact target and relation are judged; this also preserves it on uncertainty.
  const takesBack = (verdict, record) => verdict.status === AUTO_CANCEL || (verdict.status === AUTO_CORRECT && !(record.kind === 'fact' && factsOn() && changeFactOn() && conflictOn()))
  // Whoever writes memories later from the same turns (egdesk-memory-upkeep.mjs) is told which ones the person settled: taken back, asked to forget or not to remember. Nobody listens unless the bridge connects it.
  let turnSettled = null
  const settled = turn => { try { turnSettled?.(turn) } catch { /* what the person asked is done either way */ } }
  // The message that asked for it. Before the answer its turn has no id of its own yet: there it is known by its request, and in a new conversation only once that one has its id.
  const askSettled = args => {
    if (!turnSettled) return
    const { conversationId, runId } = turnOf(args.turn), tell = id => settled({ conversationId: id, ...(args.requestId ? { requestId: args.requestId } : { runId }) })
    if (conversationId) tell(conversationId); else args.onBound?.(tell)
  }
  const stillCommon = async ids => { try { return standingCommonFactIds((await activeStore())?.readGraph(), ids) } catch { return [] } }
  async function maybeCorrect(args, { retryFailed = false, askShared = false, beside = null } = {}) {
    const conversationId = turnOf(args.turn).conversationId
    const text = typeof args.message === 'string' ? args.message.trim() : ''
    if (!text || text.length > 4000) return null
    const hash = sha(text)
    const answered = cachedMemoryAnswer(conversationId, hash, { requestId: args.requestId ?? null, retryFailed })
    if (answered) return { answered }
    if (!conversationId) return null
    const pendingKey = `${conversationId}/${hash}`
    if (pendingCorrections.has(pendingKey)) {
      const carried = pendingCorrections.get(pendingKey)
      pendingCorrections.delete(pendingKey)
      return carried
    }
    const record = autoLog.get(conversationId)
    if (!record || hash === record.hash) return null
    if (record.seen.has(hash)) return null
    let early = null
    const writing = () => jobs.get(record.jobId)?.status === 'running'
    if (writing() && !beside) await waitJobReady(record.jobId)
    if (writing()) { // asked while it is being written, on the words it is made of; what was not clear before the answer is asked again after it
      if (resting() || record.turns >= AUTO_CORRECTION_TURNS) return null
      early = await askCorrection({ record, message: text, client, thresholds })
      if (!takesBack(early, record)) {
        if (early.status === AUTO_KEEP || early.status === AUTO_CORRECT) { record.seen.add(hash); record.turns += 1 }
        return null
      }
      await beside?.ready()
      if (writing()) { // Its engine may take up to JOB_TIMEOUT_MS. It is stopped here, so that the words are carried out now and are never taken for something older (maybeForbid), before the answer or after it.
        finishJob(jobs.get(record.jobId), { status: 'failed', reason: 'taken_back' }); settled(record.turn)
        autoLog.delete(conversationId); correctionLog.settled(conversationId, record.message)
        return { verdict: early.status, action: 'revert', summary: record.title ?? '', receipt: early.receipt }
      }
    }
    const job = jobs.get(record.jobId)
    if (job?.status === 'failed') { autoLog.delete(conversationId); return null }
    if (!job || job.status !== 'done' || !job.changeId || resting()) return null
    record.seen.add(hash); record.turns += 1
    if (record.turns > AUTO_CORRECTION_TURNS) { autoLog.delete(conversationId); return null }
    const details = await resolveRecordDetails(record, job.changeId)
    const askRecord = details.title && !record.title ? { ...record, title: details.title } : record
    const verdict = early ?? await askCorrection({ record: askRecord, message: text, client, thresholds })
    if (!takesBack(verdict, record)) return null
    let sharedIds = []
    if (askShared && verdict.status === AUTO_CANCEL && scopeOn() && args.agent?.profileId) {
      try {
        const graph = (await activeStore())?.readGraph(), row = graph?.membrainLog?.find(item => item?.changeId === job.changeId)
        sharedIds = sameCommonFactIds(graphForAgent(graph, args.agent.profileId), (row?.added ?? []).map(item => item?.key))
      } catch { /* nothing is asked */ }
    }
    const reverted = await revertById(job.changeId)
    if (!reverted.ok) {
      return { verdict: 'revert_failed', action: 'revert', changeId: job.changeId, reason: reverted.reason, summary: details.summary, receipt: verdict.receipt }
    }
    settled(record.turn); autoLog.delete(conversationId)
    return { verdict: verdict.status, action: 'revert', changeId: job.changeId, summary: details.summary, receipt: verdict.receipt, ...(sharedIds.length ? { shared: { factIds: await stillCommon(sharedIds), aboutLabel: details.title ?? '' } } : {}) }
  }
  async function maybeForbid(args, { retryFailed = false, onNotAsked = null, askShared = false, beside = null } = {}) {
    const conversationId = turnOf(args.turn).conversationId
    const text = typeof args.message === 'string' ? args.message.trim() : ''
    if (!text || text.length > 4000 || resting()) return null
    const hash = sha(text)
    const reqId = args.requestId ?? null
    const answered = cachedMemoryAnswer(conversationId, hash, { requestId: reqId, retryFailed })
    if (answered) return { answered }
    if (conversationId && forbidWasRead(`${conversationId}/${hash}`, reqId, retryFailed)) return null
    if (beside && (await beside.intent).status === AUTO_FORBID) await beside.ready() // what is being written may be what is to be forgotten
    const target = await activeStore()
    let graph = null
    try { graph = target ? target.readGraph() : null } catch { graph = null }
    const agent = args.agent !== undefined ? args.agent : await whoAsked(args.turn)
    const owner = scopeOn() ? agent?.profileId : null
    const scopedGraph = graph ? graphForAgent(graph, agent?.profileId ?? null) : null
    const nodesById = new Map((Array.isArray(scopedGraph?.nodes) ? scopedGraph.nodes : []).map(n => [n?.id, n]))
    const facts = (Array.isArray(scopedGraph?.nodes) ? scopedGraph.nodes : [])
      .filter(node => node && node.type === 'fact' && typeof node.id === 'string' && !node.supersededBy && node.prohibited !== true
        && (!owner || scopeAgentOf(node) === owner))
      .reverse()
      .map(node => {
        const about = typeof node.about === 'string' ? nodesById.get(node.about) : null
        return {
          id: node.id,
          label: typeof node.label === 'string' ? node.label : '',
          aboutLabel: typeof about?.label === 'string' ? about.label : '',
          displayText: typeof node.displayFact === 'string' && node.displayFact.trim() ? node.displayFact.trim() : (typeof node.value === 'string' ? node.value.trim() : ''),
          rawText: typeof node.value === 'string' ? node.value.trim() : '',
        }
      })
    const verdict = await askMemoryForbid({ message: text, facts, client, thresholds, ...(beside ? { intent: beside.intent } : {}) })
    if (verdict.status === 'none') onNotAsked?.()
    const mark = id => { forbidSeen.set(`${id}/${hash}`, reqId || true); trim(forbidSeen, MAX_PENDING * 2) }
    if (conversationId) mark(conversationId); else args.onBound?.(mark)
    if (verdict.status === AUTO_FORBID_DO_NOT_RECORD) {
      const answer = { status: 'none', reason: 'forbid_do_not_record', receipt: verdict.receipt }
      cacheMemoryAnswer(conversationId, hash, answer, reqId, args.onBound)
      return { answered: answer }
    }
    if (verdict.status === 'forbid' && verdict.target) {
      const summary = verdict.target.aboutLabel || ''
      if (!target || typeof target.applyMemoryForbid !== 'function') {
        return { verdict: 'forbid_failed', action: 'forbid', targetId: verdict.target.id, reason: 'store_unavailable', summary, receipt: verdict.receipt }
      }
      try {
        const sharedIds = askShared && owner ? sameCommonFactIds(scopedGraph, [verdict.target.id]) : []
        const done = target.applyMemoryForbid({
          factId: verdict.target.id,
          // With scoping off, keep the original common and private choices for an explicit turn Agent.
          scope: owner || scopeAgentOf(nodesById.get(verdict.target.id)) ? { agentProfileId: agent.profileId } : null,
          provenance: { turn: turnOf(args.turn) },
        })
        if (conversationId && done.revertedChangeId) {
          const rec = autoLog.get(conversationId)
          const recJob = rec ? jobs.get(rec.jobId) : null
          if (recJob?.changeId === done.revertedChangeId) autoLog.delete(conversationId)
        }
        return { verdict: 'forbidden', action: 'forbid', changeId: done.changeId, targetId: verdict.target.id, summary, receipt: verdict.receipt, ...(sharedIds.length ? { shared: { factIds: await stillCommon(sharedIds), aboutLabel: summary } } : {}) }
      } catch (error) {
        return { verdict: 'forbid_failed', action: 'forbid', targetId: verdict.target.id, reason: typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'forbid_failed', summary, receipt: verdict.receipt }
      }
    }
    if (verdict.status === 'no_target' || verdict.status === 'target_uncertain' || verdict.status === 'target_fallback') {
      return { verdict: 'forbid_failed', action: 'forbid', reason: verdict.reason || verdict.status, summary: '', receipt: verdict.receipt }
    }
    return null
  }
  // args.onForgetRead (only the caller with EGDESK_AGENT_PROJECTS gives it; the answer is the same with and without it): what this message was read as, told once.
  // A reason: the person asked to forget or not to remember, and the memory has nothing that says so. null: they did not ask, or it was carried out. Not told at all: nothing judged the message.
  async function handlePreTurn(args = {}) {
    const waiting = takeSharedForbid(args) // whatever becomes of this message below, it was the next one
    if (dreamFor?.(args.turn) || !autoOn()) return null
    args = await resolveAutoAgent(args)
    if (!args) return null
    const conversationId = turnOf(args.turn).conversationId
    const text = typeof args.message === 'string' ? args.message.trim() : ''
    if (!text || text.length > 4000) return null
    const hash = sha(text)
    const reqId = args.requestId ?? null
    let notAsked = false
    const askShared = args.boardTurn !== true // in a Board room the next message may be meant for another Agent: there only the Agent's own memory goes, as ever, and nothing is asked
    dropOldSharedAnswer(conversationId, hash, { requestId: reqId })
    const followup = await maybeSharedForbidFollowup(args, waiting)
    const cache = answer => { if (fixed !== followup) return cacheMemoryAnswer(conversationId, hash, answer, reqId, args.onBound); autoAnswers.set(`${conversationId}/${hash}`, { answer, requestId: reqId, shared: true }); trim(autoAnswers, MAX_PENDING) }
    const beside = followup?.verdict ? null : readBeside(args, hash, waiting?.again ? waiting.requestId : args.requestId)
    const fixed = followup?.verdict ? followup : (await maybeCorrect(waiting?.again ? { ...args, requestId: waiting.requestId } : args, { retryFailed: true, askShared, beside })) ?? (await maybeForbid(args, { retryFailed: true, onNotAsked: () => { notAsked = true }, askShared, beside }))
    if (fixed && fixed.verdict !== AUTO_CORRECT) askSettled(args)
    if (fixed || notAsked) {
      const read = fixed?.answered?.reason === 'forbid_do_not_record' ? 'do_not_record' : fixed?.verdict ?? fixed?.answered?.status
      args.onForgetRead?.(['do_not_record', 'forbid_failed', 'revert_failed'].includes(read) ? read : null)
    }
    if (correctionFirstOn()) {
      if (!fixed || fixed.verdict === AUTO_CORRECT) {
        const note = id => correctionLog.sent(id, text, { requestId: reqId })
        if (conversationId) note(conversationId); else args.onBound?.(note)
      } else if (fixed.answered?.reason !== 'forbid_do_not_record' && fixed.verdict !== 'shared_kept' && fixed.answered?.reason !== 'shared_forbid_kept') correctionLog.clearAll() // asked to forget or to undo, done or not
    }
    if (!fixed || fixed.answered) {
      const prev = fixed?.answered
      if (!prev) return followup?.unclear ? { status: 'shared_unclear', action: 'forbid', summary: followup.summary, contextBlock: memoryActionResultBlock({ status: 'shared_unclear', summary: followup.summary }) } : null
      const status = prev.forbidden ? 'forbidden' : SHARED_ANSWERS.get(prev.reason) ?? prev.status
      const action = prev.action || (prev.forbidden ? 'forbid' : 'revert')
      const block = memoryActionResultBlock({ status, action, summary: prev.summary || '', reason: prev.reason || '', sharedPending: prev.sharedPending })
      return block ? { ...prev, status, action, contextBlock: block } : null
    }
    if (fixed.verdict === 'shared_kept' || fixed.verdict === 'shared_gone') {
      cache({ status: 'none', reason: fixed.verdict === 'shared_kept' ? 'shared_forbid_kept' : 'shared_forbid_gone', receipt: fixed.receipt })
      return { status: fixed.verdict, action: 'forbid', summary: fixed.summary, contextBlock: memoryActionResultBlock({ status: fixed.verdict, summary: fixed.summary }) }
    }
    const sharedPending = fixed.shared?.factIds.length && askAboutShared(args, { ...fixed.shared, hash }) ? { sharedPending: true } : {}
    if (fixed.verdict === AUTO_CANCEL) {
      const answer = { status: 'reverted', changeId: fixed.changeId, receiptText: MEMBRAIN_AUTO_TEXT.reverted, receipt: fixed.receipt, ...sharedPending }
      cacheMemoryAnswer(conversationId, hash, answer, reqId, args.onBound)
      return { status: 'reverted', action: 'revert', changeId: fixed.changeId, summary: fixed.summary || '', contextBlock: memoryActionResultBlock({ status: 'reverted', action: 'revert', summary: fixed.summary || '', ...sharedPending }) }
    }
    if (fixed.verdict === AUTO_CORRECT) {
      if (conversationId) {
        pendingCorrections.set(`${conversationId}/${hash}`, fixed)
        trim(pendingCorrections, MAX_PENDING)
      }
      return { status: 'reverted', action: 'revert', changeId: fixed.changeId, summary: fixed.summary || '', contextBlock: memoryActionResultBlock({ status: 'reverted', action: 'revert', summary: fixed.summary || '' }) }
    }
    if (fixed.verdict === 'forbidden') {
      const answer = { status: 'reverted', forbidden: true, changeId: fixed.changeId, targetId: fixed.targetId, receiptText: MEMBRAIN_AUTO_TEXT.reverted, receipt: fixed.receipt, ...sharedPending }
      cache(answer)
      return { status: 'forbidden', action: 'forbid', changeId: fixed.changeId, targetId: fixed.targetId, summary: fixed.summary || '', contextBlock: memoryActionResultBlock({ status: 'forbidden', action: 'forbid', summary: fixed.summary || '', ...sharedPending }) }
    }
    if (fixed.verdict === 'revert_failed' || fixed.verdict === 'forbid_failed') {
      const answer = { status: fixed.verdict, action: fixed.action, reason: fixed.reason, ...(fixed.changeId ? { changeId: fixed.changeId } : {}), ...(fixed.targetId ? { targetId: fixed.targetId } : {}), receipt: fixed.receipt }
      cache(answer)
      return { ...answer, summary: fixed.summary || '', contextBlock: memoryActionResultBlock({ status: fixed.verdict, action: fixed.action, summary: fixed.summary || '', reason: fixed.reason || '' }) }
    }
    return null
  }
  // MBUNSURE: only the opaque handle leaves this process. Expiry and consumption are checked before any await.
  const unsureOn = () => autoOn() && (typeof unsure === 'function' ? unsure() : unsure) === true
  const offers = new Map()
  const offerLifetime = 30 * 60_000
  function dropOffer(token) {
    const offer = offers.get(token)
    if (offer) { clearTimeout(offer.timer); offers.delete(token) }
  }
  function pruneOffers() {
    const at = now()
    for (const [token, offer] of offers) if (offer.expires <= at) dropOffer(token)
  }
  function holdOffer(token, offer) {
    if (offers.size >= 50) dropOffer(offers.keys().next().value)
    const timer = setTimeout(() => offers.delete(token), Math.max(0, offer.expires - now())); timer.unref()
    offers.set(token, { ...offer, timer })
  }
  // One press at a time: the offer is away while its record is being made. When nothing was recorded it is held again for the rest of its 30 minutes, and the answer says so (retry).
  async function keep({ token } = {}) {
    if (!unsureOn()) return null
    pruneOffers()
    const offer = offers.get(token)
    if (!offer) return null
    dropOffer(token)
    const { message, turn, value } = offer
    let forced = false
    const via = { decide: async request => {
      if (forced || !request.questions.some(q => q.name === 'statement' && q.choices.some(c => c.value === value))) return client.decide(request)
      forced = true
      const questions = request.questions.filter(q => q.name !== 'statement')
      const result = questions.length ? await client.decide({ ...request, questions }) : { usage: null }
      return { ...result, answers: { ...result.answers, statement: { type: 'choice', choice: value, confidence: 1, probabilities: [{ value, probability: 1 }] } } }
    } }
    let result = null
    try { result = await proposeOne({ message, turn, via }) } finally { if (!['proposal', 'applied'].includes(result?.status)) holdOffer(token, offer) }
    // A changed graph or another judgment cannot substitute a different record for the one offered.
    if (!forced || result.kind !== 'create' || result.status !== 'proposal') return { status: 'failed', ...(offers.has(token) ? { retry: true } : {}) }
    const out = autoRecord(result, { message, turn }, true), job = jobs.get(out.jobId)
    if (job?.status === 'running') job.offer = { ...offer, token }
    return out
  }
  // The words of this message stand in for its record until the record ends (flag EGDESK_MEMBRAIN_CORRECTION_FIRST); one that states nothing to remember ends at once.
  async function propose(args = {}) {
    if (!correctionFirstOn() || oneTimeOf?.(args.turn) || dreamFor?.(args.turn)) return proposeTurn(args)
    const asked = turnOf(args.turn), text = typeof args.message === 'string' ? args.message.trim() : ''
    correctionLog.heard(asked.conversationId, text, asked)
    const end = keep => correctionLog.settled(asked.conversationId, text, keep)
    let out
    try { out = await proposeTurn(args) } catch (error) { end(true); throw error }
    const job = out?.auto === true && out.jobId ? jobPromises.get(out.jobId) : null
    if (job) void job.then(() => end(jobs.get(out.jobId)?.status !== 'done'))
    else if (out?.jobId) end(jobs.get(out.jobId)?.status !== 'done')
    else end(out?.status === 'fallback' || out?.reason === 'provider_fallback' || correctionLog.isUnclear(asked.conversationId, text))
    return out
  }
  // What the next answer of this conversation starts from: the words whose record is not finished and the facts a message of this conversation put in the place of another. null while the flag is off.
  async function corrections({ conversationId, message } = {}) {
    if (!correctionFirstOn()) return null
    const id = typeof conversationId === 'string' ? conversationId : ''
    if (!id) return []
    const waiting = correctionLog.open(id, typeof message === 'string' ? message.trim() : '') // before the graph: a record that ends in between is told twice, never missed
    let graph = null
    try { graph = (await activeStore())?.readGraph() ?? null } catch { graph = null }
    return correctionsForTurn({ waiting, recorded: recordedCorrections(graph, id) })
  }
  async function proposeTurn(args = {}) {
    // A conversation started without saved history: its text goes to no judge of memory, and the screen says nothing about it.
    if (oneTimeOf?.(args.turn)) return { status: 'skipped', reason: 'one_time' }
    if (dreamFor?.(args.turn)) return { status: 'rest' }
    if (!autoOn()) return proposeBase(args)
    args = await resolveAutoAgent(args)
    if (!args) return { status: 'skipped', reason: 'no_matching_memory' }
    const conversationId = turnOf(args.turn).conversationId
    const text = typeof args.message === 'string' ? args.message.trim() : ''
    const hash = text ? sha(text) : ''
    if (pendingSharedForbid.has(conversationId) && pendingSharedForbid.get(conversationId).hash !== hash) pendingSharedForbid.delete(conversationId) // another message was answered in between without a reading before it
    dropOldSharedAnswer(conversationId, hash, { runId: turnOf(args.turn).runId })
    const fixed = (await maybeCorrect(args)) ?? (await maybeForbid(args))
    if (fixed && fixed.verdict !== AUTO_CORRECT) askSettled({ ...args, requestId: null })
    if (fixed?.answered) return fixed.answered
    if (fixed && fixed.verdict !== AUTO_CORRECT) correctionLog.clearAll()
    if (fixed?.verdict === AUTO_CANCEL) {
      const answer = { status: 'reverted', changeId: fixed.changeId, receiptText: MEMBRAIN_AUTO_TEXT.reverted, receipt: fixed.receipt }
      cacheMemoryAnswer(conversationId, hash, answer)
      return answer
    }
    if (fixed?.verdict === 'forbidden') {
      const answer = { status: 'reverted', forbidden: true, changeId: fixed.changeId, targetId: fixed.targetId, receiptText: MEMBRAIN_AUTO_TEXT.reverted, receipt: fixed.receipt }
      cacheMemoryAnswer(conversationId, hash, answer)
      return answer
    }
    if (fixed?.verdict === 'revert_failed' || fixed?.verdict === 'forbid_failed') {
      const answer = { status: fixed.verdict, action: fixed.action, reason: fixed.reason, ...(fixed.changeId ? { changeId: fixed.changeId } : {}), ...(fixed.targetId ? { targetId: fixed.targetId } : {}), receipt: fixed.receipt }
      cacheMemoryAnswer(conversationId, hash, answer)
      return answer
    }
    const result = await proposeBase(args)
    const out = autoRecord(result, args)
    if (fixed?.verdict === AUTO_CORRECT) {
      if (out?.auto) return { ...out, reverted: { changeId: fixed.changeId } }
      return { status: 'reverted', changeId: fixed.changeId, receiptText: MEMBRAIN_AUTO_TEXT.reverted, receipt: fixed.receipt }
    }
    // FAIL_LINE covers decisions that never started a job too. Log only a closed outcome,
    // not the message, target, model answer, turn IDs or credentials. No ontology write.
    if (['none', 'uncertain', 'fallback', 'skipped'].includes(out.status) && (typeof failLine === 'function' ? failLine() : failLine) === true) {
      const reason = ['completion_or_fact', 'complete_target', 'provider_fallback', 'no_structure_change', 'no_open_plans', 'no_ontology', 'plan_exists', 'not_configured', 'unreachable'].includes(out.reason) ? out.reason
        : out.partial ? 'partial' : out.status === 'none' && out.receipt?.statement?.value === 'neither' ? 'no_state_change' : out.status === 'none' ? 'no_accepted_proposal' : out.status
      try { (failLog ?? console.info)('[qa-membrain] ' + JSON.stringify({ status: out.status, reason })) } catch { /* diagnostic only */ }
    }
    const value = out.receipt?.statement?.value
    if (unsureOn() && out.status === 'uncertain' && out.receipt?.useCase === 'membrain.create' && ['plan', 'present', ...(pastOn() ? ['past'] : [])].includes(value)) {
      pruneOffers()
      const token = randomUUID()
      holdOffer(token, { message: args.message, turn: turnOf(args.turn), value, expires: now() + offerLifetime })
      return { ...out, unsure: { token, value } }
    }
    return out
  }
  function autoRecord(result, args, kept = false) {
    const conversationId = turnOf(args.turn).conversationId
    let out = result
    if (result?.status === 'proposal' && result.proposalId) {
      const entry = pending.get(result.proposalId)
      // lane ONTOLABEL: the kind the decision model chose for this fact (a closed value of the judgment already made; no further call)
      if (entry && entry.kind === 'fact' && !entry.multi) entry.judgedKind = entry.guide ? 'guide' : result.receipt?.kind?.state === 'accepted' && result.receipt.kind.value === 'changed' ? 'changed' : 'fact'
      if (entry && kept) entry.kept = true
      if (entry) { entry.auto = true; entry.autoSummary = autoSummary({ title: entry.title ?? null, kind: entry.kind, message: entry.message ?? String(args.message).trim() }) }
      const started = confirm({ proposalId: result.proposalId, turn: args.turn })
      if (started.status === 'running' && started.jobId) {
        const text = String(args.message).trim()
        if (conversationId) autoLog.set(conversationId, { jobId: started.jobId, title: entry?.title ?? null, kind: entry?.kind, message: entry?.message ?? text, hash: sha(text), seen: new Set(), turns: 0, turn: turnOf(args.turn) })
        out = { ...result, auto: true, jobId: started.jobId, receiptText: MEMBRAIN_AUTO_TEXT.recorded(autoSummary({ title: entry?.title ?? null, kind: entry?.kind, message: entry?.message ?? text })) }
      }
    }
    return out
  }

  // Flag EGDESK_MEMBRAIN_AUTO: the automatic records of one conversation, read from the change log, so a receipt line can be drawn again under its own answer after a redraw or restart.
  // null when AUTO is off (the route then does not exist). A reverted record stays listed with state 'reverted'.
  const MAX_RECEIPTS = 200
  const receiptValueOn = () => { try { return (typeof receiptValue === 'function' ? receiptValue() : receiptValue) === true } catch { return false } } // lane RCPTVALUE (EGDESK_RECEIPT_VALUE, default off)
  // Round n: the line says what was recorded (names and values the change-log row stored); a row without such values keeps the line saved at record time.
  const summaryOfRow = (row, graph) => recordSummary(row, { graph, hash: sha }) || (typeof row?.provenance?.autoSummary === 'string' && row.provenance.autoSummary ? row.provenance.autoSummary : autoSummary({}))
  async function receipts({ conversationId, times = false } = {}) {
    if (!autoOn() && !dreamQuestions) return null
    const wanted = typeof conversationId === 'string' ? conversationId.trim() : ''
    if (!wanted || wanted.length > 200) return { status: 'ok', receipts: [] }
    const questions = dreamQuestions?.(wanted) ?? []
    const target = await activeStore()
    if (!target || !autoOn()) return { status: 'ok', receipts: questions }
    let log
    try { log = target.changeLog() } catch { return { status: 'ok', receipts: [] } }
    let graph = null
    try { graph = target.readGraph() } catch { graph = null }
    const rows = (Array.isArray(log) ? log : []).filter(row => row?.provenance?.auto === true && row.provenance.turn?.conversationId === wanted && row.provenance.turn.answerId && row.changeId).slice(-MAX_RECEIPTS)
    return { status: 'ok', receipts: rows.map(row => {
      const summary = summaryOfRow(row, graph)
      const reverted = !!row.revertedAt
      const detail = recordDetail(row, { graph })
      const shownValue = receiptValueOn() && !reverted ? recordValue(row, { summary }) : '' // lane RCPTVALUE: flag off, no key at all
      // Lane ONTOLINK: what the line opens in the ontology window, read from the same row (nothing new is stored)
      const target = recordTarget(row)
      return { changeId: row.changeId, answerId: String(row.provenance.turn.answerId), runId: String(row.provenance.turn.runId ?? ''), state: reverted ? 'reverted' : 'recorded', text: reverted ? MEMBRAIN_AUTO_TEXT.undone(summary) : (conflictReceiptText(row, summary) ?? MEMBRAIN_AUTO_TEXT.recorded(summary)), ...(detail ? { detail } : {}), ...(shownValue ? { value: shownValue } : {}), ...(target ? { target } : {}), ...(times === true ? { at: row.at ?? null } : {}) } // times: only the engine's talk results ask (flag EGDESK_TALK_RESULTS_TO_ENGINE)
    }).concat(questions) }
  }

  return {
    onTurnSettled: listener => { turnSettled = typeof listener === 'function' ? listener : null }, // flag EGDESK_MEMORY_UPKEEP
    propose, confirm, receipts, unsureOn, keep, handlePreTurn, corrections, forgetConversation: id => { correctionLog.clear(id); pendingSharedForbid.delete(id) }, forgetWaiting: () => correctionLog.clearAll(),
    // Lane ONTOLINK: while AUTO is on the graph the window reads is marked, so a log row may link back to the answer that recorded it (provenance.turn, already stored)
    recordLinks: () => autoOn(),
    job: jobId => { const job = jobs.get(jobId); return job ? { jobId: job.jobId, status: job.status, kind: job.kind, ...(job.reason ? { reason: job.reason } : {}), ...(job.reasonDetail ? { reasonDetail: job.reasonDetail } : {}), ...(job.retry ? { retry: true } : {}), ...(job.changeId ? { changeId: job.changeId } : {}), ...(job.doneText ? { doneText: job.doneText } : {}), ...(job.scope ? { scope: job.scope } : {}), ...(job.receiptText ? { receiptText: job.receiptText } : {}), ...(job.receiptDetail ? { receiptDetail: job.receiptDetail } : {}), ...(job.receiptValue ? { receiptValue: job.receiptValue } : {}) } : null },
    async revert({ changeId } = {}) {
      if (!on()) return { status: 'disabled' }
      const target = await activeStore()
      if (!target) return { status: 'failed', reason: 'store_unavailable' }
      try { return { status: 'reverted', ...target.revertChange(changeId, { provenance: { source: 'membrain-revert', revertedAt: new Date(now()).toISOString() } }) } }
      catch (error) { return { status: 'failed', reason: typeof error?.code === 'string' ? error.code.toLowerCase().slice(0, 60) : 'revert_failed' } }
    },
  }
}
