import { publicText, safeSlice } from './codex-chat-values.mjs'
import { FOREGROUND_DECISION_TIMEOUT_MS } from './egdesk-decision-client.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// Seeing a remembered thing by talking (flag EGDESK_MEMORY_SHOW_BY_TALK, default off; DM conversations only; round p lane MEMSHOW).
// After a human message's answer is finished, the decision model answers one question (memory_show_pick): does the message ask to SEE what is remembered
// about one of the listed concepts of the ontology graph, and which? Sure enough: the screen opens the Ontology window (or brings the open one forward) by
// the rule it already has for a record link, and the window selects that concept, centres its own camera on it and rings the concept and its facts once.
// Nothing else changes; no receipt sentence is made (the result is on screen) and nothing is stored. Code decides only facts (is the concept listed, does it
// have a place in the window). No word list decides. The decision model sees the message and the concepts' names by number (the names the window itself
// shows); a fact's text, a memo or an id never leaves the device.

// A findable record of what was shown would be one new person-facing sentence; none is shown by default (승인 대기).
export const MEMORY_SHOW_TALK_TEXT = Object.freeze({ receipt: null })

export const SHOW_MAX_CONCEPTS = 40
export const SHOW_TITLE_CHARS = 80
export const MEMORY_SHOW_QUESTION = 'Does the Message ask the assistant to SHOW the person what is remembered about one of the listed concepts, that is, to open or look at the record of that thing in the memory map (answer concept_N with that concept\'s number)? When the Message uses a contrastive negation (such as asking not for one concept but for another), choose only the affirmatively requested listed concept. Answer none when the Message is about anything else, including arranging or laying out a remembered thing on the Desk as a visual flow diagram or timeline, a plain question that only wants an answer in words, a request to remember, change or forget something, showing a card or a Board, pure negations asking not to open the memory map or not to show remembered records, quoted or hypothetical examples of memory requests, and when it does not make clear which listed concept it means. Concepts are given only so you know what exists.'

const idOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const titleOf = value => (typeof value === 'string' ? safeSlice(publicText(value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(), SHOW_TITLE_CHARS * 2), SHOW_TITLE_CHARS) : '')
const normalizedConceptTitle = title => (typeof title === 'string' ? title.normalize('NFKC').toLowerCase() : '')
const conceptTitleAmbiguous = (concepts, target) => {
  const key = normalizedConceptTitle(target?.title)
  return concepts.filter(item => normalizedConceptTitle(item.title) === key).length > 1
}
const NOT_CONCEPT = new Set(['fact', 'agent_note', 'place'])
const PROHIBITED_STATES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'prohibit', 'tombstoned', 'tombstone', 'prohibition', 'never'])
const normPolicyKey = v => (typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '')
function isProhibitedNode(node) {
  return Boolean(node && typeof node === 'object' && (
    node.prohibited === true || node.forbidden === true || node.forbid === true || node.doNotRemember === true || node.deleted === true
    || PROHIBITED_STATES.has(normPolicyKey(node.status))
    || PROHIBITED_STATES.has(normPolicyKey(node.type))
    || PROHIBITED_STATES.has(normPolicyKey(node.kind))
    || PROHIBITED_STATES.has(normPolicyKey(node.memoryPolicy))
  ))
}
function collectBlockedIds(graph) {
  const blocked = new Set()
  for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    if (!Array.isArray(list)) continue
    for (const rule of list) {
      const id = typeof rule === 'string' ? rule : (rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.id)
      if (typeof id === 'string' && id) blocked.add(id)
    }
  }
  for (const row of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
    if (row?.kind === 'forbid' && typeof row.targetId === 'string' && row.targetId) blocked.add(row.targetId)
  }
  return blocked
}

/**
 * The concepts that can be meant: [{ id, title }]. The window's own view of the graph (every Agent's records too, as the 'Agent 전용 기록' list): a node that is
 * not a fact, a note or a place, not a snapshot, with a name and, when the graph lists occurrences, a place in the window. Concepts with a recorded fact come first
 * (a fact about the graph), then store order; ids once; first SHOW_MAX_CONCEPTS.
 */
export function memoryShowConcepts(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const blocked = collectBlockedIds(graph)
  const placed = Array.isArray(graph?.occurrences) ? new Set(graph.occurrences.map(item => item?.conceptId)) : null
  const withFacts = new Set(nodes.filter(node => node?.type === 'fact' && !isProhibitedNode(node) && !blocked.has(node.id) && typeof node.about === 'string').map(node => node.about))
  const out = []
  const seen = new Set()
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || NOT_CONCEPT.has(node.type) || node.snapshotId != null || node.timeSlice != null || isProhibitedNode(node)) continue
    const title = titleOf(node.label)
    if (!idOk(node.id) || blocked.has(node.id) || !title || seen.has(node.id) || (placed && !placed.has(node.id))) continue
    seen.add(node.id); out.push({ id: node.id, title })
  }
  const first = out.filter(item => withFacts.has(item.id))
  return [...first, ...out.filter(item => !withFacts.has(item.id))].slice(0, SHOW_MAX_CONCEPTS)
}

/** The question's input: the concepts' names by number and the person's message. */
export function memoryShowInput({ message, concepts } = {}) {
  const list = Array.isArray(concepts) ? concepts : []
  const msg = typeof message === 'string' ? message.trim() : ''
  return `Concepts:\n${list.map((item, i) => `${i + 1}. ${item?.title ?? ''}`).join('\n')}\n\nMessage:\n${msg}`
}

const questionFor = concepts => choiceQuestion('memory_show_pick', MEMORY_SHOW_QUESTION, [
  ...concepts.map((item, i) => ({ value: `concept_${i + 1}`, description: `The Message asks to see what is remembered about concept ${i + 1} in the memory map (not to arrange or lay it out on the Desk as a visual flow diagram or timeline).` })),
  { value: 'none', description: 'The Message does not ask to open or view a listed concept\'s record in the memory map (including requests to arrange or lay out a remembered thing on the Desk as a visual flow diagram or timeline, plain questions, memory edits, showing a card or Board, pure negations, quoted examples, or unclear targets).' },
])

/**
 * askMemoryShow({ message, graph, client, thresholds?, timeoutMs?, signal? }) → { status: 'show'|'none'|'uncertain'|'fallback', conceptId?, receipt? }
 * One question. An unsure, unreadable or failed answer shows nothing; neither does 'none' or a number that is not listed.
 */
export async function askMemoryShow({ message, graph, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.normalize('NFC').trim() : ''
  if (!text || text.length > 4000) return { status: 'none', reason: 'invalid_input' }
  const concepts = memoryShowConcepts(graph)
  if (!concepts.length) return { status: 'none', reason: 'no_concepts' }
  const thresholds = decisionThresholds(overrides)
  const safeTimeoutMs = timeoutMs === undefined ? undefined : (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 120_000) : undefined)
  let result
  try { result = await client.decide({ input: memoryShowInput({ message: text, concepts }), questions: [questionFor(concepts)], timeoutMs: safeTimeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = readChoice(result?.answers, 'memory_show_pick', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.memory_show', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  const pick = typeof read.value === 'string' ? /^concept_([1-9]\d?)$/.exec(read.value) : null
  const concept = pick ? concepts[Number(pick[1]) - 1] : null
  if (!concept) return { status: 'none', receipt }
  if (conceptTitleAmbiguous(concepts, concept)) return { status: 'none', reason: 'concept_ambiguous', receipt }
  return { status: 'show', conceptId: concept.id, receipt }
}

/** Once per turn: the first answer is applied by the screen, a repeat only says the same without applying. Nothing is stored. graph: () => the store's current graph (or null). */
export function createMemoryShowTalk({ enabled = () => false, client, graph, thresholds, log, timeoutMs = FOREGROUND_DECISION_TIMEOUT_MS } = {}) {
  const seen = new Map()
  const keep = (key, value) => {
    seen.delete(key)
    seen.set(key, value)
    if (seen.size > 200) seen.delete(seen.keys().next().value)
  }
  return {
    async intent(body, { signal } = {}) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      if (signal?.aborted) return { status: 'none' }
      const room = typeof body?.clientThreadId === 'string' && body.clientThreadId.trim() && body.clientThreadId.length <= 300 && !body.clientThreadId.includes('\0') ? body.clientThreadId : null
      const runId = idOk(body?.turn?.runId) ? body.turn.runId : null
      if (!room || !runId) return { status: 'none', reason: 'invalid_input' }
      const key = JSON.stringify([room, runId])
      if (seen.has(key)) return { ...seen.get(key), apply: false }
      const pending = { status: 'none' }
      keep(key, pending) // a second request of the same turn never asks again, whatever the first one answers
      let current = null
      try { current = typeof graph === 'function' ? await graph() : null } catch { current = null }
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { if (seen.get(key) === pending) seen.delete(key); return { status: 'none' } }
      }
      const result = await askMemoryShow({ message: body.message, graph: current, client, thresholds: resolvedThresholds, timeoutMs, signal })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (pub.status !== 'show') {
        if ((pub.status === 'fallback' || pub.status === 'uncertain') && seen.get(key) === pending) seen.delete(key)
        return { status: 'none' }
      }
      const out = { status: 'show', conceptId: pub.conceptId }
      keep(key, out)
      return { ...out, apply: true }
    },
  }
}
