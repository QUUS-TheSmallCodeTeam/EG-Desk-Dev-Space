import { choiceQuestion, compactText, decisionThresholds, readChoice, uniqueOptions } from './egdesk-decision-questions.mjs'

// MemBrain records on its own (round l/m follow-up, flag EGDESK_MEMBRAIN_AUTO, default off).
// The person gives quality feedback by talking; nobody configures or confirms anything. When MemBrain's proposal comes out, the same
// confirm path (job, hash check, change log, revert) runs without a click and the screen shows one quiet receipt line.
// The next messages (3 at most) may cancel or correct the record: the decision model answers one question; no word list decides.

// Every new person-facing sentence of this flow (one place; not approved yet). Neither depends on a last syllable.
export const MEMBRAIN_AUTO_TEXT = Object.freeze({
  recorded: summary => `기억 지도에 기록했습니다: ${summary}`,
  reverted: '방금 기록을 되돌렸습니다',
  undone: summary => `기록을 되돌렸습니다: ${summary}`, // the receipt of an earlier record that was reverted (shown again under its own answer)
  // Round n (receipt summary made of the recorded values): the joiners and the three plan states. None depends on a last syllable.
  pair: (name, value) => `${name}: ${value}`,
  list: ', ',
  more: count => `외 ${count}개`,
  moved: (from, to) => `${from} → ${to}`,
  complete: '완료',
  cancel: '취소',
  change: '변경',
  // Round n (lane ONTOLABEL; not approved yet): the name tag of a single fact whose value is the person's own words. Made of closed values only: the kind the decision
  // model chose (provenance.judged.kind) and whether the write made the thing (provenance.judged.thing). None depends on a last syllable.
  mark: ' · ',
  newThing: '새 대상',
  judged: Object.freeze({ fact: '사실', changed: '바뀐 값', guide: '지침' }),
  // Forgotten in an Agent's own memory while the memory everyone reads holds the same value: the question the engine asks the person, word for word.
  sharedForbid: '모두가 읽는 기억에도 있습니다. 거기서도 지울까요?',
})

// Lane ONTOLABEL: the closed values a record's judgment chose, kept in the change-log row's provenance (automatic records only). No table, no column: provenance is free JSON.
export const JUDGED_KINDS = Object.freeze(['fact', 'changed', 'guide'])
export const JUDGED_THINGS = Object.freeze(['new', 'listed'])
const asObj = value => (value && typeof value === 'object' ? value : {})
const safeText = value => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '')
const AGENT_NOTE_TRANSITIONS = Object.freeze({ complete: MEMBRAIN_AUTO_TEXT.complete, cancel: MEMBRAIN_AUTO_TEXT.cancel, change: MEMBRAIN_AUTO_TEXT.change })
const ID_CONTROL = /[\u0000-\u001f\u007f]/
/** judgedOf({ kind, thing }) → { kind, thing } with closed values only, or null. */
export function judgedOf(input = {}) {
  const { kind, thing } = asObj(input)
  return JUDGED_KINDS.includes(kind) && JUDGED_THINGS.includes(thing) ? { kind, thing } : null
}
// 0 = the person's own words are never repeated in the line (the name tag is used). A positive number shows own words of at most that many characters as "name: words".
// Kept at 0 until the owner chooses (see the lane report); the tooltip always carries the whole text.
export const RECEIPT_OWN_WORDS_CHARS = 0
export const RECEIPT_DETAIL_CHARS = 2000

export const AUTO_CORRECTION_TURNS = 3
export const AUTO_TEXT_CHARS = 200
export const AUTO_CANCEL = 'cancel'
export const AUTO_CORRECT = 'correct'
export const AUTO_KEEP = 'keep'
export const AUTO_CORRECTION_QUESTION = 'The assistant has just recorded the item shown under "Recorded just now" into the person\'s knowledge base. Is the Message telling the assistant to undo that record (cancel), to fix it because it is wrong, for example about the wrong thing or with wrong content (correct), or is it about something else, so the record stays (keep)? Judge only from the Message and the record; a message that merely goes on talking is keep.'
const OPTIONS = [
  { value: AUTO_CANCEL, description: 'The Message asks to undo or forget what was just recorded.' },
  { value: AUTO_CORRECT, description: 'The Message says what was just recorded is wrong (wrong thing or wrong content) and should be redone.' },
  { value: AUTO_KEEP, description: 'The Message is about something else, or goes on without questioning the record.' },
]

/** Short line for the receipt: the thing's name, with a clip of the text for a fact; a new thing has only the clip. */
export function autoSummary(input = {}) {
  const { title, kind, message } = asObj(input)
  const name = compactText(safeText(title), 40)
  const clip = compactText(safeText(message), 40)
  if (name && kind !== 'fact') return name
  if (name) return clip ? `${name} (${clip})` : name
  return clip || '새 기록'
}

/**
 * Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO): what the receipt of a record opens in the ontology window. Read only from what the change-log row already stores
 * (no new field is written): the thing a fact is about, the snapshot a plan change touched or a create made, else the row's subject.
 * recordTarget(row) → { conceptId?, snapshotId? } or null when the row names nothing that can be opened.
 */
export const RECORD_TARGET_ID_CHARS = 200
export function recordTarget(row) {
  if (!row || typeof row !== 'object') return null
  const id = value => (typeof value === 'string' && value.trim() && value.length <= RECORD_TARGET_ID_CHARS && !ID_CONTROL.test(value) ? value : '')
  const added = (Array.isArray(row.added) ? row.added : []).filter(item => item && item.record && typeof item.record === 'object')
  let conceptId = '', snapshotId = ''
  if (row.kind === 'fact_note') conceptId = id(added.find(item => item.collection === 'nodes' && item.record.type === 'fact')?.record.about)
  else if (row.kind === 'agent_note') conceptId = id(added.find(item => item.collection === 'nodes')?.key)
  else snapshotId = id(row.snapshotId) || id(added.find(item => item.collection === 'snapshots')?.record.snapshotId)
  conceptId ||= id(row.subjectId)
  return conceptId || snapshotId ? { ...(conceptId ? { conceptId } : {}), ...(snapshotId ? { snapshotId } : {}) } : null
}

export const RECEIPT_NAME_CHARS = 40
export const RECEIPT_VALUE_CHARS = 40
export const RECEIPT_LIST_MAX = 3
export const RECEIPT_CHARS = 90

/**
 * recordSummary(row, { graph?, hash? }) → the short receipt line made only of what the change-log row stored (names, parts, the from/to of a moved part), or ''.
 * row is one entry of the ontology store's change log. graph (optional) only resolves the label of a thing the row names by id. hash (optional) is the hash function of
 * provenance.messageHash: a stored value that is byte for byte the person's own message is not repeated (the name alone is the line).
 * Nothing here reads meaning out of words: stored values are joined and clipped. '' means the row holds no such value and the caller falls back to the earlier line.
 */
export function recordSummary(row, options = {}) {
  if (!row || typeof row !== 'object') return ''
  const { graph = null, hash = null, ownWordsChars = RECEIPT_OWN_WORDS_CHARS } = asObj(options)
  const T = MEMBRAIN_AUTO_TEXT
  const name = value => compactText(safeText(value), RECEIPT_NAME_CHARS)
  const added = (Array.isArray(row.added) ? row.added : []).filter(item => item && item.record && typeof item.record === 'object')
  const nodeLabel = id => {
    const made = added.find(item => item.collection === 'nodes' && item.key === id)?.record
    const node = made ?? (Array.isArray(graph?.nodes) ? graph.nodes.find(item => item?.id === id) : null)
    return typeof node?.label === 'string' ? node.label : ''
  }
  const listed = parts => {
    const shown = parts.slice(0, RECEIPT_LIST_MAX).join(T.list)
    return parts.length > RECEIPT_LIST_MAX ? `${shown} ${T.more(parts.length - RECEIPT_LIST_MAX)}` : shown
  }
  const clip = text => compactText(text, RECEIPT_CHARS)
  if (row.kind === 'fact_note') {
    const said = typeof row.provenance?.messageHash === 'string' ? row.provenance.messageHash : null
    const parts = []
    // lane ONTOLABEL: closed judgment values stored with the record (common records only; an Agent's own record keeps its stored label, which names the Agent)
    const judged = row.provenance?.scope === 'agent' ? null : judgedOf(row.provenance?.judged ?? {})
    for (const item of added) {
      if (item.collection !== 'nodes' || item.record.type !== 'fact') continue
      const about = name(nodeLabel(item.record.about))
      if (!about) continue
      const value = typeof item.record.value === 'string' ? item.record.value.trim() : ''
      let sameHash = false
      if (value && said && typeof hash === 'function') {
        try { sameHash = hash(value) === said } catch { sameHash = false }
      }
      const own = !value || sameHash
      // the person's own words are not repeated: the stored label of the record (thing and kind of record) is the line
      if (own && value && Number.isFinite(ownWordsChars) && ownWordsChars > 0 && value.length <= ownWordsChars) parts.push(T.pair(judged?.thing === 'new' ? about + T.mark + T.newThing : about, value))
      else if (own && judged) parts.push([about, ...(judged.thing === 'new' ? [T.newThing] : []), T.judged[judged.kind]].join(T.mark))
      else parts.push(own ? (name(item.record.label) || about) : T.pair(about, compactText(value, RECEIPT_VALUE_CHARS)))
    }
    return parts.length ? clip(listed(parts)) : ''
  }
  if (row.kind === 'create_present' || row.kind === 'create_plan' || row.kind === 'create_past') {
    const snapshot = added.find(item => item.collection === 'snapshots')?.record
    const title = name(snapshot?.label)
    if (!title) return ''
    const parts = added.filter(item => item.collection === 'occurrences' && item.record.parentRef != null).map(item => name(item.record.label || nodeLabel(item.record.conceptId))).filter(Boolean)
    return clip(parts.length ? T.pair(title, listed(parts)) : title)
  }
  if (row.kind === 'agent_note') {
    const note = name(added.find(item => item.collection === 'nodes')?.record.label)
    const state = typeof row.transition === 'string' && Object.hasOwn(AGENT_NOTE_TRANSITIONS, row.transition) ? AGENT_NOTE_TRANSITIONS[row.transition] : null
    return note ? clip(state ? T.pair(note, state) : note) : ''
  }
  if (row.kind === 'complete' || row.kind === 'cancel' || row.kind === 'change') {
    const changes = Array.isArray(row.changes) ? row.changes : []
    const stored = changes.find(item => item?.collection === 'snapshots' && item.key === row.snapshotId)
    const live = Array.isArray(graph?.snapshots) ? graph.snapshots.find(item => item?.snapshotId === row.snapshotId) : null
    const title = name(stored?.before?.label ?? live?.label)
    if (!title) return ''
    const moved = changes.find(item => item?.collection === 'occurrences' && typeof item.before?.conceptId === 'string' && typeof item.after?.conceptId === 'string')
    const from = moved ? name(moved.before.label || nodeLabel(moved.before.conceptId)) : ''
    const to = moved ? name(moved.after.label || nodeLabel(moved.after.conceptId)) : ''
    const tail = [T[row.kind], from && to ? T.moved(from, to) : ''].filter(Boolean).join(T.list)
    return clip(T.pair(title, tail))
  }
  return ''
}

/**
 * recordDetail(row, { graph? }) → the whole stored text of a fact record for the receipt's tooltip ("name: value" per fact, one per line), or ''.
 * Only stored values are joined; other kinds of record have no longer text than their line.
 */
export function recordDetail(row, options = {}) {
  if (!row || typeof row !== 'object' || row.kind !== 'fact_note') return ''
  const { graph = null } = asObj(options)
  const added = (Array.isArray(row.added) ? row.added : []).filter(item => item && item.record && typeof item.record === 'object')
  const labelOf = id => {
    const node = added.find(item => item.collection === 'nodes' && item.key === id)?.record ?? (Array.isArray(graph?.nodes) ? graph.nodes.find(item => item?.id === id) : null)
    return typeof node?.label === 'string' ? node.label.trim() : ''
  }
  const lines = []
  for (const item of added) {
    if (item.collection !== 'nodes' || item.record.type !== 'fact') continue
    const value = typeof item.record.value === 'string' ? item.record.value.trim() : ''
    if (!value) continue
    const about = labelOf(item.record.about)
    lines.push(about ? MEMBRAIN_AUTO_TEXT.pair(about, value) : value)
  }
  const text = lines.join('\n')
  if (text.length <= RECEIPT_DETAIL_CHARS) return text
  let end = Math.max(1, RECEIPT_DETAIL_CHARS - 1)
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
  }
  return text.slice(0, end) + '…'
}

// Lane RCPTVALUE (flag EGDESK_RECEIPT_VALUE, default off): what a receipt line adds so a person can tell WHAT was recorded: the fact's own value, else its label, cut short.
// Read only from the change-log row (the same fact the line names); the person's own words, no new words. '' when the row has no fact, or the line already shows it.
export const RECEIPT_VALUE_SHOWN_CHARS = 40
export function recordValue(row, options = {}) {
  if (!row || typeof row !== 'object' || row.kind !== 'fact_note') return ''
  const { summary = '' } = asObj(options)
  const fact = (Array.isArray(row.added) ? row.added : []).find(item => item?.collection === 'nodes' && item.record && typeof item.record === 'object' && item.record.type === 'fact')?.record
  if (!fact) return ''
  const own = typeof fact.value === 'string' && fact.value.trim() ? fact.value : (typeof fact.label === 'string' ? fact.label : '')
  const shown = compactText(own, RECEIPT_VALUE_SHOWN_CHARS)
  return shown && !safeText(summary).includes(shown) ? shown : ''
}

/** The record as the decision model reads it: the subject's name and the first 200 characters of the recorded text. */
export function recordedInput(input = {}) {
  const { title, message } = asObj(input)
  return `Recorded just now:\n- Subject: ${compactText(safeText(title), 80) || '(a new thing)'}\n- Text: ${compactText(safeText(message), AUTO_TEXT_CHARS)}`
}

/**
 * askCorrection({ record, message, client, thresholds?, timeoutMs?, signal? }) → { status: 'cancel'|'correct'|'keep'|'uncertain'|'fallback', receipt? }
 * One choice question (membrain_correction). An unsure, unreadable or failed answer is never an action.
 */
export async function askCorrection(input = {}) {
  const { record, message, client, thresholds: overrides, timeoutMs, signal } = asObj(input)
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const thresholds = decisionThresholds(overrides)
  let result
  try { result = await client.decide({ input: `${recordedInput(record)}\n\nMessage:\n${safeText(message).trim()}`, questions: [choiceQuestion('membrain_correction', AUTO_CORRECTION_QUESTION, OPTIONS)], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const read = readChoice(result?.answers, 'membrain_correction', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.correction', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  return { status: [AUTO_CANCEL, AUTO_CORRECT].includes(read.value) ? read.value : AUTO_KEEP, receipt }
}

// Round y (O-14, P1-04): decision-model memory forbid / forget judgment (no keyword rules).
// Step 1 (membrain_forbid_intent) reads only the message; Step 2 (membrain_forbid_target) runs only when Step 1 is accepted as forbid.
// Safe no-op options ('none' / '목록에 없음') sit first so any fallback choice never deletes a memory.
export const AUTO_FORBID_NONE = 'none'
export const AUTO_FORBID = 'forbid'
export const AUTO_FORBID_DO_NOT_RECORD = 'do_not_record'
export const FORBID_TARGET_NONE = '목록에 없음'
export const FORBID_MAX_CANDIDATES = 40
export const AUTO_FORBID_INTENT_QUESTION = 'Classify the Message with respect to the person\'s knowledge base memory: choose forbid if the Message asks to forget, delete, remove, erase, stop remembering, or undo an already stored memory or fact in the knowledge base; choose do_not_record if the Message explicitly instructs not to remember, save, store, or record information mentioned in this current Message (such as a code, password, personal fact, or note), even when the same Message states a new fact or value alongside that prohibition; otherwise choose none. Answer none for any screen or UI undo request (such as undoing moving, resizing, arranging, or editing a card, Board, layout, or text), as well as any ordinary question, statement, or new fact to remember. Judge only from the Message.'
const FORBID_INTENT_OPTIONS = [
  { value: AUTO_FORBID_NONE, description: 'The Message neither asks to delete or undo an already stored memory nor forbids recording the current Message; includes undoing a screen or UI action (moving, resizing, arranging, or editing a card, Board, layout, or text), as well as ordinary questions, statements, or new facts to remember.' },
  { value: AUTO_FORBID, description: 'The Message asks to forget, delete, remove, erase, stop remembering, or undo an already stored memory or fact in the knowledge base.' },
  { value: AUTO_FORBID_DO_NOT_RECORD, description: 'The Message explicitly tells the assistant not to remember, save, store, or record information contained in this current Message (such as a code, password, personal fact, or note), even when a new fact or value is stated in the same Message.' },
]
export const AUTO_FORBID_TARGET_QUESTION = `The Message asks to forget, delete, remove, undo, or stop remembering a stored memory. Which listed memory does it refer to? Choose ${FORBID_TARGET_NONE} if none of the listed memories matches.`

/** Step 1 by itself: askForbidIntent({ message, client, thresholds?, timeoutMs?, signal? }) -> { status: 'none'|'uncertain'|'fallback'|'do_not_record'|'forbid', receipt? }. It never throws; 'forbid' says only that the message asks for it. */
export async function askForbidIntent(input = {}) {
  const { message, client, thresholds: overrides, timeoutMs, signal } = asObj(input)
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const text = safeText(message).trim()
  if (!text) return { status: 'none' }
  const thresholds = decisionThresholds(overrides)
  let first
  try {
    first = await client.decide({
      input: `Message:\n${text}`,
      questions: [choiceQuestion('membrain_forbid_intent', AUTO_FORBID_INTENT_QUESTION, FORBID_INTENT_OPTIONS)],
      timeoutMs,
      signal,
    })
  } catch { return { status: 'fallback', reason: 'unreachable' } }
  const intent = readChoice(first?.answers, 'membrain_forbid_intent', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.forbid', intent: { value: intent.value, confidence: intent.confidence, state: intent.state }, usage: first?.usage }
  if (intent.state !== 'accepted') return { status: 'uncertain', receipt }
  if (intent.value === AUTO_FORBID_DO_NOT_RECORD) return { status: AUTO_FORBID_DO_NOT_RECORD, receipt }
  return { status: intent.value === AUTO_FORBID ? AUTO_FORBID : 'none', receipt }
}

/**
 * askMemoryForbid({ message, facts, client, thresholds?, timeoutMs?, signal?, intent? })
 * -> { status: 'none'|'uncertain'|'fallback'|'do_not_record'|'forbid'|'no_target'|'target_uncertain'|'target_fallback', target?, receipt? }
 * intent: step 1 when it was asked already (what askForbidIntent gave, or its promise); it is not asked again.
 */
export async function askMemoryForbid(input = {}) {
  const { message, facts = [], client, thresholds: overrides, timeoutMs, signal, intent } = asObj(input)
  const { status, reason, receipt: read } = await (intent ?? askForbidIntent(input))
  if (status !== AUTO_FORBID) return { status, ...(reason ? { reason } : {}), ...(read ? { receipt: read } : {}) }
  const receipt = read ?? { useCase: 'membrain.forbid' }
  const text = safeText(message).trim(), thresholds = decisionThresholds(overrides)
  const list = (Array.isArray(facts) ? facts : []).filter(item => item && typeof item.id === 'string' && item.id).slice(0, FORBID_MAX_CANDIDATES)
  if (!list.length) return { status: 'no_target', reason: 'no_matching_memory', receipt }
  const options = uniqueOptions([
    { label: FORBID_TARGET_NONE, description: 'None of the listed memories matches what the Message asks to forget, remove, or undo.', item: null },
    ...list.map(item => {
      const about = compactText(safeText(item.aboutLabel), 40)
      const shown = compactText(safeText(item.displayText) || safeText(item.rawText) || safeText(item.label), 80)
      const label = compactText(about ? `${about}: ${shown}` : shown, 120)
      const raw = compactText(safeText(item.rawText), 160)
      const description = raw && raw !== shown ? raw : (about || 'Stored memory')
      return { label, description, item }
    }),
  ])
  let second
  try {
    second = await client.decide({
      input: `Message:\n${text}`,
      questions: [choiceQuestion('membrain_forbid_target', AUTO_FORBID_TARGET_QUESTION, options)],
      timeoutMs,
      signal,
    })
  } catch { return { status: 'target_fallback', reason: 'unreachable', receipt } }
  const pick = readChoice(second?.answers, 'membrain_forbid_target', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  receipt.target = { value: pick.value, confidence: pick.confidence, state: pick.state }
  if (pick.state !== 'accepted') return { status: 'target_uncertain', reason: 'target_uncertain', receipt }
  const chosen = options.find(opt => opt.value === pick.value)?.item ?? null
  if (!chosen) return { status: 'no_target', reason: 'no_matching_memory', receipt }
  return { status: 'forbid', target: chosen, receipt }
}

// The person's answer to MEMBRAIN_AUTO_TEXT.sharedForbid, read from their next message. The safe answer sits first; only a sure 'delete_common' ever removes a common memory.
export const SHARED_FORBID_OTHER = 'other'
export const SHARED_FORBID_KEEP = 'keep'
export const SHARED_FORBID_DELETE = 'delete_common'
export const SHARED_FORBID_QUESTION = 'The assistant has just removed a memory of its own and asked the person the question shown under "Asked just now": whether to remove the same memory from the memory everyone reads as well. What does the Message answer: remove it there too (delete_common), or leave it there (keep)? Choose other if the Message is about something else, asks something back, only repeats the request to forget, or does not clearly answer that question. Judge only from the Message and the question.'
const SHARED_FORBID_OPTIONS = [
  { value: SHARED_FORBID_OTHER, description: 'The Message is about something else, asks something back, only repeats the request to forget, or does not clearly answer the question.' },
  { value: SHARED_FORBID_KEEP, description: 'The Message answers no: the memory everyone reads stays as it is.' },
  { value: SHARED_FORBID_DELETE, description: 'The Message clearly answers yes: remove it from the memory everyone reads as well.' },
]

/** askSharedForbidFollowup({ message, aboutLabel, client, thresholds?, timeoutMs?, signal? }) → { status: 'other'|'keep'|'delete_common'|'uncertain'|'fallback', receipt? } (one choice question, membrain_shared_forbid) */
export async function askSharedForbidFollowup(input = {}) {
  const { message, aboutLabel, client, thresholds: overrides, timeoutMs, signal } = asObj(input)
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const text = safeText(message).trim(), about = compactText(safeText(aboutLabel), 80)
  if (!text) return { status: SHARED_FORBID_OTHER }
  const thresholds = decisionThresholds(overrides)
  let result
  try {
    result = await client.decide({
      input: `Asked just now:\n${about ? `- About: ${about}\n` : ''}- Question: ${MEMBRAIN_AUTO_TEXT.sharedForbid}\n\nMessage:\n${text}`,
      questions: [choiceQuestion('membrain_shared_forbid', SHARED_FORBID_QUESTION, SHARED_FORBID_OPTIONS)], timeoutMs, signal,
    })
  } catch { return { status: 'fallback', reason: 'unreachable' } }
  const read = readChoice(result?.answers, 'membrain_shared_forbid', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'membrain.shared_forbid', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  return { status: [SHARED_FORBID_KEEP, SHARED_FORBID_DELETE].includes(read.value) ? read.value : SHARED_FORBID_OTHER, receipt }
}

// Did this run's answer ask the person that question? Only a finished answer nobody stopped, and only when the question is the last thing it asks: a "네" to anything else must not remove a memory.
// The engine is told to say it word for word; its own spelling of the same question counts, EG-Desk's own lines in the run do not.
const ASKED_SHARED_FORBID = /(?:거기(?:에)?서도|(?:모두가읽는|공통)기억(?:에)?서도)(?:함께|같이)?(?:지울까요|지워드릴까요|삭제할까요|삭제해드릴까요)$/u
export function askedSharedForbid(run) {
  if (run?.status !== 'completed' || run.stopRequested || !Array.isArray(run.messages)) return false
  const last = run.messages.findLast(m => m?.role === 'assistant' && m.phase !== 'commentary' && !String(m.id ?? '').startsWith('egdesk-flow:') && safeText(m.text).trim())
  if (last?.status !== 'complete') return false
  const said = safeText(last.text).normalize('NFKC').replace(/[\s*_`~"'“”‘’「」]/gu, ''), at = said.lastIndexOf('?')
  return at >= 0 && ASKED_SHARED_FORBID.test(said.slice(0, at))
}

// Round y (O-14, P1-03 & P1-04): verified host outcome for a memory cancel/forbid request on this turn, delivered to the engine before turn/start.
export const MEMORY_ACTION_RESULT_KEY = 'egdesk_memory_action_result'
export function memoryActionResultBlock(input = {}) {
  const { status, action = 'revert', summary = '', reason = '', sharedPending = false } = asObj(input)
  const cleanSummary = compactText(safeText(summary), 120)
  const cleanReason = compactText(safeText(reason), 80)
  const target = cleanSummary ? [`- Target: ${cleanSummary}`] : []
  if (sharedPending === true && (status === 'reverted' || status === 'forbidden')) {
    return [
      'EG-Desk verified host result for this turn: before your reply, EG-Desk already executed the person\'s memory cancellation or forbid request for this message, in this Agent\'s own memory only.',
      `- Action: ${status === 'forbidden' ? 'forbid (removed and blocked from this Agent\'s own memory)' : 'revert (removed from this Agent\'s own memory)'}`,
      ...target,
      '- Result: succeeded for this Agent\'s own memory.',
      '- Still there: the memory everyone reads holds the same value as a record of its own. It was NOT removed.',
      `This verified host result supersedes egdesk_talk_requests for this memory action. Briefly confirm to the person that this Agent's own memory was removed, then ask exactly this, word for word, and nothing else: "${MEMBRAIN_AUTO_TEXT.sharedForbid}"`,
      'Do not say or imply that the memory everyone reads was removed or will be, not even after the person agrees, unless a later verified host result says that it succeeded.',
    ].join('\n')
  }
  // The answer to that question, when it is not simply carried out ('forbidden') or failed ('forbid_failed').
  const shared = {
    shared_kept: ['The person was asked whether to remove the same value from the memory everyone reads as well, and chose to keep it there.', '- Result: nothing was removed; the memory everyone reads was left as it is.',
      'This verified host result supersedes egdesk_talk_requests for this memory action. Briefly confirm to the person that the memory everyone reads was left as it is.'],
    shared_gone: ['The person was asked whether to remove the same value from the memory everyone reads as well, and agreed.', '- Result: nothing was left to remove; that value is no longer a current record in the memory everyone reads (it was removed or corrected in the meantime).',
      'This verified host result supersedes egdesk_talk_requests for this memory action. Briefly tell the person that it is no longer there.'],
    shared_unclear: ['The person was asked whether to remove the same value from the memory everyone reads as well, and EG-Desk could not tell whether this message answers that.', '- Result: nothing was done; the value was NOT removed from the memory everyone reads.',
      'This verified host result supersedes egdesk_talk_requests for that removal only. Do not say or imply that it was removed there or will be. If this message agrees to remove it, tell the person clearly that it was not removed from the memory everyone reads. Otherwise answer the message as usual.'],
  }
  if (Object.hasOwn(shared, status ?? '')) return [`EG-Desk verified host result for this turn: ${shared[status][0]}`, ...target, ...shared[status].slice(1)].join('\n')
  if (status === 'reverted' || status === 'forbidden') {
    const label = status === 'forbidden' ? 'forbid (removed and blocked from memory)' : 'revert (removed from memory)'
    return [
      'EG-Desk verified host result for this turn: before your reply, EG-Desk already executed the person\'s memory cancellation or forbid request for this message.',
      `- Action: ${label}`,
      ...(cleanSummary ? [`- Target: ${cleanSummary}`] : []),
      '- Result: succeeded (removed from the ontology).',
      'This verified host result supersedes egdesk_talk_requests for this memory action. Briefly confirm to the person that this memory was undone or removed.',
    ].join('\n')
  }
  if (status === 'revert_failed' || status === 'forbid_failed' || status === 'failed') {
    const label = action === 'forbid' ? 'forbid (remove and block memory)' : 'revert (undo recent memory record)'
    return [
      'EG-Desk verified host result for this turn: before your reply, EG-Desk attempted to handle the person\'s memory cancellation or forbid request for this message, and it FAILED / WAS NOT EXECUTED.',
      `- Action: ${label}`,
      ...(cleanSummary ? [`- Target: ${cleanSummary}`] : []),
      `- Result: failed / not executed${cleanReason ? ` (${cleanReason})` : ''}.`,
      '- Ontology state: unchanged (the memory was NOT removed or reverted).',
      'This verified host result supersedes egdesk_talk_requests for this memory action. Do not give a brief okay or neutral completion acknowledgement, and do not claim or imply that the cancellation or removal succeeded or will happen. Clearly tell the person that the cancellation or removal failed or could not be executed and that the memory was not removed.',
    ].join('\n')
  }
  return null
}
