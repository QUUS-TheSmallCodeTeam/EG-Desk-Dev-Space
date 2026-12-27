import { createHash, createHmac, randomBytes } from 'node:crypto'
import { choiceQuestion, compactText, predicateQuestion, readChoice, sha256Hex } from './egdesk-decision-questions.mjs'
import { previousReplyInput } from './egdesk-previous-reply.mjs'
import { SPEECH_HYBRID_TWO_STEP_ASK, SPLIT_WORDINGS, isHybridTwoStep, WRITE_SPEECH_DESIGNS, speechDesignInterpretations, speechDesignQuestions, speechHybridSecondQuestions, speechSegments } from './egdesk-speech-grounding.mjs'
import { ACTION_MEMORY_RULE, MIN_CALL_MS, PROVENANCE_BASES, REAL_CLOCK, YES, NO, allowsPage, clockLine, pageBlock, reconstructMemory, record, settleBefore, stableAlias, ternary } from './egdesk-wiki-reconstruction.mjs'

// PROTOTYPE (not wired into the turn path): what the system does with a turn's memory, by turn position.
//
//   FIRST turn of a session (the answering model holds no live conversation): reconstruct memory from the wiki.
//   MID-SESSION (the conversation is alive in the answering model's context): do NOT reconstruct. Fetch only what the
//     next judgment needs, from the runtime-enumerated candidates minus what the live context already holds (receipts).
//   EVERY turn: a system judgment whether this turn's content should enter the ontology, over runtime options
//     (existing candidate pages, "new page", "do not add"). It produces a PROPOSAL; only the host's write path stores,
//     and only after its flag, permission and revision checks. Never a prompt to the person.
// Speech time/provenance for a recorded utterance come from the ISOLATED axes design (each sentence quoted in its own
// questions, real call 2026-11-24: 3 of 6 labels installed, 0 wrong, predicates not needed).

/**
 * Turn position from real runtime facts, not from the message. Unknown or doubtful means 'first': reconstructing again
 * costs tokens (receipts limit that), assuming a live context that is gone would cost the answer.
 *  - threadId: the existing native thread (absent on a brand-new conversation)
 *  - priorCompletedTurns: completed turns the store has for it
 *  - startsFreshThread: this turn will call thread/start (not thread/resume)
 *  - compacted: the host knows the native context was compacted (no signal is wired today; see markContextCompacted)
 *  - resumed: the thread was restored with its history (thread/resume), which keeps the context
 */
export function deriveTurnPosition({ threadId = null, priorCompletedTurns = 0, startsFreshThread = false, compacted = false, resumed = false, foreign = false } = {}) {
  if (typeof threadId !== 'string' || !threadId) return { kind: 'first', reason: 'no_native_thread' }
  if (startsFreshThread) return { kind: 'first', reason: 'fresh_native_thread' }
  if (!(Number.isSafeInteger(priorCompletedTurns) && priorCompletedTurns > 0)) return { kind: 'first', reason: 'no_prior_turns' }
  if (compacted) return { kind: 'first', reason: 'context_compacted' }
  // The engine's thread holds a turn EG-Desk did not run (another Codex client continued it), or this could not be checked (L7 c25):
  // what EG-Desk delivered earlier says nothing about what the model holds now, so the turn is a first turn until memory was re-sent.
  if (foreign) return { kind: 'first', reason: 'foreign_turns' }
  return { kind: 'mid', reason: resumed ? 'resumed_thread_with_history' : 'live_thread' }
}

/** Receipts count only for the same native thread and only on a LIVE thread (this process loaded it and has followed every turn since: no unseen
 * compaction, revert or turn of another client); anything else is "the model may not hold it" (L7 c25: a resumed thread is not live). */
export function usableReceipts(delivered, position, threadKey) {
  const ok = position?.kind === 'mid' && position.reason === 'live_thread' && record(delivered) && delivered.usable === true && delivered.threadKey === threadKey && typeof threadKey === 'string'
  return ok ? delivered : { usable: false, pages: {}, threadKey: threadKey ?? null }
}

// Held pages by title only, or (heldDigest) with their status and the start of their content, so "does the held material already cover this"
// can actually be judged. With titles alone the judge cannot know what a title leaves out (real run: "그럼 롤백 조건은?" got need 0.02
// although the rollback page was not held).
const heldBlock = (titles, digest) => (Array.isArray(digest) && digest.length
  ? digest.map(h => `- ${compactText(h.title, 120)} | status=${h.status}\n  ${compactText(h.excerpt, 200)}`).join('\n')
  : titles.length ? titles.map(t => `- ${compactText(t, 120)}`).join('\n') : '(nothing)')
// The stored pages that are NOT held, by title only. Without it the judge cannot tell whether anything relevant exists beyond what is held: the
// first end-to-end run answered need 0.02 for "아까 jev hook 흐름 다시 정리해줘" because the held pages looked related, while the page that
// actually holds the flow (not held) was invisible to it. Complete means every readable non-held page is listed.
export const CATALOG_LIMIT = 80
const catalogBlock = list => (list.length ? list.slice(0, CATALOG_LIMIT).map(p => `- ${compactText(p.title, 90)} | time=${p.time} | status=${p.status}`).join('\n') + (list.length > CATALOG_LIMIT ? `\n(${list.length - CATALOG_LIMIT} more stored pages are not listed)` : '') : '(none)')
/**
 * The one rule that decides whether the mid-session fetch is skipped, from a triage result (also applied by the measurement scorer to real answers).
 * A decided courtesy "yes" skips. A decided need "no" skips when the conversation already holds pages, their content was shown to the triage,
 * and the complete list of the other stored pages was shown: no new material is needed, and the held pages are what the turn refers to.
 * Anything else fetches (an undecided need, nothing held, an incomplete list).
 * Recall no longer overrides a decided need "no" (L7 c18). Pointing back to something said IN this conversation is not a memory fetch, and the
 * scan cannot tell what "그 내용" is without the conversation (real all-on run 2026-11-25, s2 "방금 그 내용 정리해줘": need 0, recall 0.96 ->
 * fetched; the scan then picked unrelated PostgreSQL pages at 0.90 / 0.98, and still 0.80 / 0.66 when told which held pages the previous
 * reply was given with). In every real mid-session triage with the current inputs (9), a decided need "no" was never wrong; where material
 * was missing (a-mid, j-mid) need was 1 although recall was high too. legacyRecall: true is the c11 rule, for the scorer of measurements
 * that were made under it.
 */
export function triageSkipsFetch(triage, { skipOnNeed = true, heldExcerpts = true, legacyRecall = false } = {}) {
  if (triage?.courtesy?.state === 'yes') return true
  if (skipOnNeed === false || heldExcerpts === false || triage?.catalog?.complete !== true || triage?.need?.state !== 'no') return false
  if (legacyRecall === true) return triage?.recall?.state === 'no'
  return Number.isSafeInteger(triage?.held) && triage.held > 0
}
const TRIAGE_RULES = ['You are a system judge deciding what stored memory a turn needs. Judge only from the message, the list of what the answering model already holds, the titles of the stored pages that are not held, and any live conversation shown. Never invent anything.',
  'A title tells you the topic of a stored page, not everything in it. The held list shows the start of each held page.'].join('\n')
/**
 * One small call, independent yes/no questions (held pages with their start; the other stored pages by title only):
 *  - tn_courtesy: is the message only thanks, a greeting, an acknowledgement or other small talk? (a plain social-act question;
 *    the first real run answered "does it need stored material?" with 1.0 for "고마워", so the skip no longer rests on that question)
 *  - tn_need: does it ask for or report something the held pages do not already cover?
 *  - tn_recall: does the message point back to earlier material and ask for it to be recalled, summarized or re-organized? (a request like that
 *    cannot be judged covered from the start of a few held pages; real run: need 0.02 although the page holding the flow was not held)
 *  - tn_record: is it worth keeping as a record?
 * The fetch is skipped on a decided courtesy "yes", or on a decided need "no" only when the held content AND the complete list of the other stored
 * pages were shown and recall is a decided "no". Undecided or failed answers, a truncated list or a recall request always fetch.
 */
// The real c24 answer (memory-action-v1): with the action rule the triage still said need .99 for "전체 테스트 돌리고 결과 알려줘", and that is
// honest: the run needs facts that no held page covers (the repository, the test output), just not stored pages. So the triage is not where
// an action request is stopped. What changes is what the fetch may return (R3, a code rule over one decided yes/no): for a decided "yes" to
// tn_action no stored page is fetched by turn memory; the context selection, which judges every record against the action itself under the
// same rule set (c23: all twelve 0 for the test run, the design record 1.0 for the design question), is the only path that may attach a
// record to such a turn. Undecided or "no": as before.
// With the assistant message right before the turn (flag turnMemory.previousReply), two triage questions get one more sentence (L7 c23,
// R4; the bar is unchanged; without that message both questions are byte for byte as before). Real c26 (previous-reply-v1):
//   "ㅇㅇ" after "… 계속 갈까요?"  tn_courtesy .66 (.99 without the message): a yes to a yes/no question read as an acknowledgement.
//   "좋다. 다음 진행" after "… 이 버전 어떠세요? OK면 … 8번 갑니다."  tn_record .95: the go-ahead was read as recording the version the
//   ASSISTANT described; the question did not say that only the person's own statement counts.
export const COURTESY_WITH_PREVIOUS = 'A short yes, no or go-ahead that answers a question or a proposal in the assistant\'s message (for example "ㅇㅇ" or "네" after "계속 갈까요?") is an answer that decides something, not a courtesy.'
export const RECORD_WITH_PREVIOUS = 'Judge only what the person\'s own message states: the assistant\'s message is context for what the person answers, never part of the person\'s statement. Agreeing to, approving or saying go ahead to what the assistant proposed ("좋다", "ㅇㅇ", "다음 진행") is not a record by itself.'

export const TN_ACTION = 'Does the message ask the assistant to carry out an operation outside the conversation, such as running a command or tests, building, deploying, opening a page or sending something, rather than to answer, explain, summarize or recall something?'

const safeTailSlice = (text, max) => {
  if (typeof text !== 'string' || !Number.isFinite(max) || max <= 0) return ''
  if (text.length <= max) return text
  let start = text.length - Math.floor(max)
  if (start > 0 && start < text.length && text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++
  return text.slice(start)
}
const safeIsoEpoch = value => (Number.isSafeInteger(value) && Math.abs(value) <= 8.64e15 ? new Date(value).toISOString() : null)
const safeDecisionTimeout = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(value, 120_000) : fallback)

export async function triageTurn({ message, heldTitles = [], heldDigest = null, stored = null, live = null, client, askedAt = null, signal, timeoutMs = 2000, extraQuestions = [], extraEvidence = '', ruleSet = 'default', previousReply = null } = {}) {
  if (signal?.aborted) {
    return { status: 'fallback', reason: 'aborted', courtesy: { state: 'unknown', p: null }, need: { state: 'unknown', p: null }, recall: { state: 'unknown', p: null }, record: { state: 'unknown', p: null }, catalog: null, usage: null }
  }
  const safeTimeoutMs = safeDecisionTimeout(timeoutMs, 2000)
  // extraQuestions: self-contained questions of another turn-start judgment (the browser entry) that ride on this one request. They are
  // appended AFTER the triage questions, never named tn_*, and their answers are returned untouched in `extra`; the triage reading ignores them.
  const withPrevious = previousReplyInput(previousReply).length > 0
  const riders = (Array.isArray(extraQuestions) ? extraQuestions : []).filter(q => q && typeof q.name === 'string' && !q.name.startsWith('tn_')).slice(0, 8) // c29: the browser entry rides with two request predicates and up to six card predicates (was 2)
  const questions = [
    predicateQuestion('tn_courtesy', withPrevious ? `${'Is the message only a courtesy: thanks, a greeting, an acknowledgement or other social small talk, with no question, request, report or decision in it?'} ${COURTESY_WITH_PREVIOUS}` : 'Is the message only a courtesy: thanks, a greeting, an acknowledgement or other social small talk, with no question, request, report or decision in it?'),
    predicateQuestion('tn_need', Array.isArray(stored)
      ? 'Does the message ask for, or report, something that the held pages and the conversation do not already cover, so that stored pages that are not held (listed below, titles only) would help the answering model decide, verify or do what the message calls for?'
      : 'Does the message ask for, or report, something that the held pages and the conversation do not already cover, so that stored notes or documents beyond the held ones would improve the answer?'),
    ...(Array.isArray(stored) ? [predicateQuestion('tn_recall', 'Does the message point back to something discussed or worked on earlier (for example by saying "earlier", "last time" or "again") and ask for it to be recalled, summarized or re-organized, rather than ask for one new fact or one narrow detail?')] : []),
    predicateQuestion('tn_record', withPrevious ? `${'Does this message state something worth keeping as a record: a new fact, a decision, a plan, or a change in the status of something already recorded? Greetings, thanks, small talk and pure questions are not.'} ${RECORD_WITH_PREVIOUS}` : 'Does this message state something worth keeping as a record: a new fact, a decision, a plan, or a change in the status of something already recorded? Greetings, thanks, small talk and pure questions are not.'),
    // 'action' rule set only (L7 c22): is this a request to carry out an operation? Code then fetches no stored page for it (prepareTurnMemory).
    ...(ruleSet === 'action' ? [predicateQuestion('tn_action', TN_ACTION)] : []),
    ...riders,
  ]
  const input = [{ role: 'developer', content: ruleSet === 'action' ? `${TRIAGE_RULES}\n${ACTION_MEMORY_RULE}` : TRIAGE_RULES },
    { role: 'user', content: `Held in the answering model's context:\n${heldBlock(heldTitles, heldDigest)}` },
    ...(Array.isArray(stored) ? [{ role: 'user', content: `Stored pages that are not held (titles only):\n${catalogBlock(stored)}` }] : []),
    ...(typeof live === 'string' && live.trim() ? [{ role: 'user', content: `Live conversation (recent turns, bounded):\n${safeTailSlice(live, 3000)}` }] : []),
    ...previousReplyInput(previousReply),
    { role: 'user', content: `${clockLine(askedAt)}\nMessage:\n${message}` },
    // c28: the evidence of the riding questions (the browser entry's open pages), after the message; absent: the request is as before, byte for byte
    ...(typeof extraEvidence === 'string' && extraEvidence.trim() ? [{ role: 'user', content: extraEvidence }] : [])]
  try {
    const result = await client.decide({ input, questions, timeoutMs: safeTimeoutMs, signal })
    return { status: 'ready', courtesy: ternary(result.answers?.tn_courtesy), need: ternary(result.answers?.tn_need), recall: ternary(result.answers?.tn_recall), record: ternary(result.answers?.tn_record),
      ...(ruleSet === 'action' ? { action: ternary(result.answers?.tn_action) } : {}),
      catalog: Array.isArray(stored) ? { listed: Math.min(stored.length, CATALOG_LIMIT), complete: stored.length <= CATALOG_LIMIT } : null, usage: result.usage ?? null,
      held: Array.isArray(heldTitles) ? heldTitles.length : 0, // how many held pages the triage was shown (the skip rule needs at least one)
      ...(riders.length ? { extra: Object.fromEntries(riders.map(q => [q.name, result.answers?.[q.name] ?? { type: 'missing' }])) } : {}) }
  } catch (error) { return { status: 'fallback', reason: error?.code ?? 'unreachable', courtesy: { state: 'unknown', p: null }, need: { state: 'unknown', p: null }, recall: { state: 'unknown', p: null }, record: { state: 'unknown', p: null }, catalog: null, usage: null } }
}

const WRITE_RULES = [
  'You are a system judge deciding whether a message should be added to the stored ontology. You choose among the listed options only.',
  'Options are existing pages, a new page, or no addition. Thanks, greetings, small talk and questions are not recorded.',
  'A message that reports a plan as done is a status change of that plan page, not a new fact. A relayed statement stays attributed. Never invent a page.',
].join('\n')

// The time of a status-change reading when the sentence's own time label was not installed: a report that something is done is about
// something before the utterance, a report of a plan about something after it. Derived by code from the decided status (R3), never guessed.
// (Real run 2026-11-25, s9: target 0.99, status done 0.94, time label past_unspecified 0.73 under its 0.85 bar -> slice 'unknown' -> the
// writer refused the proposal as invalid and no reading was kept.)
const SLICE_OF_STATUS = Object.freeze({ done: 'past', plan: 'planned' })
export const readingSlice = (rec, status) => (rec.slice !== 'unknown' ? rec.slice : (typeof status === 'string' && Object.hasOwn(SLICE_OF_STATUS, status) ? SLICE_OF_STATUS[status] : 'unknown'))
const SLICE_OF = Object.freeze({ past_anchored: 'past', past_unspecified: 'past', at_utterance: 'present', ongoing_no_end: 'present', future_anchored: 'planned', future_unspecified: 'planned' })
/**
 * Labels (isolated axes, installed only above their bars) -> the page attributes of a recorded utterance.
 * Nothing is forced: an axis that was not installed stays unknown. No calendar value is computed here.
 */
export function recordFromLabels(label) {
  const form = label?.form ?? 'unknown', time = label?.time ?? 'unknown', source = label?.source ?? 'unknown'
  const slice = form === 'plan' ? 'planned' : form === 'conditional' ? 'hypothetical' : form === 'assertion' ? (typeof time === 'string' && Object.hasOwn(SLICE_OF, time) ? SLICE_OF[time] : 'unknown') : 'unknown'
  const status = form === 'plan' ? 'plan' : form === 'assertion' && slice === 'past' ? 'done' : 'unknown'
  const kind = source === 'attributed_report' ? 'reported_by_other' : 'utterance'
  const basis = PROVENANCE_BASES.includes(source) ? source : null
  return { slice, status, provenance: { kind, by: 'user', ...(basis ? { basis } : {}) }, form, recordable: form !== 'question' }
}

/** Labels of one utterance (one entry per sentence) merged the same way the write judgment merges them, and the page attributes they give. */
export function mergeSpeechLabels(interpretations) {
  const labels = mergedLabels(interpretations)
  return { labels, record: recordFromLabels(labels) }
}

function mergedLabels(interpretations) {
  const usable = interpretations.filter(k => k.form !== 'question')
  if (!usable.length) return { source: 'unknown', form: interpretations.some(k => k.form === 'question') ? 'question' : 'unknown', time: 'unknown' }
  const same = axis => usable.every(k => k[axis] === usable[0][axis]) ? usable[0][axis] : 'unknown'
  return { source: same('source'), form: same('form'), time: same('time') }
}

// ---- write target, design 'about' (flag; the default 'choice' design is unchanged) ----
// Real answers, 2026-11-24. With candidate pages the single choice was decisive (the plan page 1.00, twice). With NO candidate it was not:
// "new" 0.73 / 0.73 / 0.80 against "none" 0.24 / 0.21 / 0.15 (confidence 0.6 / 0.6 / 0.7, under the 0.75 bar), for three utterances the
// recording triage had no doubt about. The choice asked two things at once: WHERE this belongs and WHETHER to record it at all, and the
// second one is already decided, decisively, by tn_record before this judgment runs.
// 'about' asks neither as a forced choice. Each candidate gets its own yes/no question ("is this message about THIS record?"), and code
// derives the target: exactly one yes and every other a decided no -> that record; every one a decided no (or there is no candidate) ->
// a new record; anything else -> undecided, and nothing is written. "Do not add" stays where it is decided: tn_record.
// ---- truthfulness about records (L7 c17) ----
// The write judgment runs AFTER the answer, so the answering model cannot know whether anything will be recorded (real all-on run 2026-11-25,
// s9: the answer said "네, 기록해 두겠습니다." and nothing was recorded). It is told so, on the turns where a record may follow: a first turn
// (its recording triage is still running when the turn starts) and a mid-session turn whose triage said the message is worth recording.
// What was actually noted reaches it on a later turn through the confirmation note (confirmInConversation), which it may then state.
export const RECORDING_RULE = '[recording] EG-Desk, not you, decides after your reply whether anything from this message is recorded, and a record stays unconfirmed until the person confirms it. Do not say that you have recorded, saved or noted anything, or that you will. If something was noted, you will be told on a later turn.'
/**
 * The record state of a turn as one draft-check evidence item: what EG-Desk has noted in this session and not yet had confirmed, and that
 * nothing is recorded during the reply. noted: [{ title, status }] (already permission-checked by the caller).
 */
export function recordStateEvidence(noted = []) {
  const list = (Array.isArray(noted) ? noted : []).filter(n => n && typeof n.title === 'string' && n.title.trim() && ['done', 'plan', 'superseded'].includes(n.status)).slice(0, 3)
  const words = { done: 'done', plan: 'planned', superseded: 'outdated' }
  const text = ['EG-Desk record state for this reply: nothing is recorded or saved during the reply; a record, if any, is made by EG-Desk after it and stays unconfirmed until the person confirms it.',
    list.length ? `Noted earlier in this conversation and not yet confirmed: ${list.map(n => `"${compactText(n.title, 120)}" reported as ${words[n.status]}`).join('; ')}.` : 'Nothing has been noted in this conversation that awaits confirmation.'].join(' ')
  return { id: 'record-state', kind: 'memory', time: 'present', status: null, source: 'system', text }
}

export const WRITE_TARGET_DESIGNS = Object.freeze(['choice', 'about'])
// The design turn memory uses unless told otherwise (2026-11-24 real re-measurement, 6 requests: the per-record predicates answered 0 or 1
// in every case, while the 'choice' target of the same three new-record utterances stayed undecided, 0.6-0.7, 3 of 3). 'choice' stays
// selectable for comparison. judgeTurnWrite's own default is still 'choice' for its other callers (the browser task record).
export const TURN_MEMORY_WRITE_TARGET = 'about'
const ABOUT_RULES = [
  'You are a system judge reading one message against stored records. Every question is about ONE record or ONE sentence: answer each on its own, whatever the others are.',
  'A record is the record the message is about only when the message reports on, completes, changes or corrects that very record. A record that only belongs to the same task, or that the message would affect indirectly, is not it.',
  'A message that reports a plan as done is about that plan record. A correction ("not X but Y") is about the record that holds X. Never invent a record.',
].join('\n')
/** abouts: one ternary per candidate -> { target: index | 'new' | null, reason } (pure; the judge never names the target itself). */
export function deriveWriteTarget(abouts) {
  if (!abouts.length) return { target: 'new', reason: 'no_candidates' }
  const yes = abouts.map((a, i) => (a.state === 'yes' ? i : -1)).filter(i => i >= 0), unknown = abouts.filter(a => a.state !== 'yes' && a.state !== 'no').length
  if (unknown) return { target: null, reason: 'target_undecided' }
  if (yes.length > 1) return { target: null, reason: 'target_ambiguous' }
  return yes.length === 1 ? { target: yes[0], reason: 'one_record' } : { target: 'new', reason: 'no_record_fits' }
}

// 'hybrid-two-step': after the first request, a second small one asks the split predicates of only the source / time axes the axes answers left
// uninstalled (speechHybridSecondQuestions), with the same input. Its answers are merged under their own names; if it fails, those axes stay
// unknown (never guessed). Any other design: the first answers as they are, no second request.
export const SECOND_LABEL_RULES = 'You are a system judge reading one message. Every question is about ONE sentence of it: answer each on its own, whatever the others are.'
async function secondLabelStep({ design, wording, answers, spans, message, input, client, signal, timeoutMs }) {
  if (!isHybridTwoStep(design)) return { answers }
  const questions = speechHybridSecondQuestions(answers, spans, message, { wording, askUnspecified: design === SPEECH_HYBRID_TWO_STEP_ASK })
  if (!questions.length) return { answers, second: { questions: 0 } }
  // The sentence questions need only the message (with its clock): the stored records of the first request are not sent again (up to 8
  // records of 500 characters would otherwise ride along a second time).
  const secondInput = [{ role: 'developer', content: SECOND_LABEL_RULES }, input.at(-1)]
  try {
    const second = await client.decide({ input: secondInput, questions, timeoutMs, signal })
    const names = new Set(questions.map(q => q.name))
    return { answers: { ...answers, ...Object.fromEntries(Object.entries(second.answers ?? {}).filter(([name]) => names.has(name))) }, second: { questions: questions.length, usage: second.usage ?? null } }
  } catch (error) { return { answers, second: { questions: questions.length, failed: error?.code ?? 'unreachable' } } }
}

/**
 * The pages the write judgment may name, as at most `max` pages (judgeTurnWrite reads the first 8). Up to the cap the order is the old one:
 * this turn's picks, then the held pages in delivery order (the request is unchanged). Over the cap, code decides which pages stay, in this order:
 *   1 this turn's picks;  2 held pages the message names (title, as the selection's own name rule);  3 the pages the previous reply was given with
 *   (`previous`: the referent of "그 내용");  4 the other held pages, the most recently delivered first.
 * The pages kept are listed in the old order. Nothing here reads page text or asks a model.
 */
export function writeCandidateOrder({ message = '', picks = [], held = [], previous = [], pages, scope = null, max = 8 } = {}) {
  const safeMax = Number.isSafeInteger(max) && max >= 0 ? Math.min(max, 64) : 8
  const all = [...new Set([...(Array.isArray(picks) ? picks : []), ...(Array.isArray(held) ? held : [])])].map(id => pages?.get?.(id)).filter(p => p && allowsPage(p, scope))
  if (all.length <= safeMax) return all
  const ids = new Set(all.map(p => p.id)), pickSet = new Set(Array.isArray(picks) ? picks : [])
  const text = String(message || '').normalize('NFC').toLowerCase()
  const named = p => { const t = String(p.title ?? '').normalize('NFC').trim().toLowerCase(); return t.length >= (/^[\x00-\x7f]+$/.test(t) ? 3 : 2) && text.includes(t) }
  const rank = [...(Array.isArray(picks) ? picks : []).filter(id => ids.has(id)), ...all.filter(p => !pickSet.has(p.id) && named(p)).map(p => p.id),
    ...(Array.isArray(previous) ? previous : []).filter(id => ids.has(id)), ...[...(Array.isArray(held) ? held : [])].reverse().filter(id => ids.has(id))]
  const keep = new Set([...new Set(rank)].slice(0, safeMax))
  return all.filter(p => keep.has(p.id))
}

/**
 * judgeTurnWrite({ message, candidates, client, askedAt, signal, timeoutMs, maxCandidates, targetDesign }) -> { proposal, followUp?, receipt }
 * candidates: pages (already permission-filtered by the caller). One stateless call: which page/new/none, which candidates
 * the new page relates to, and the isolated speech axes for each sentence. The proposal carries no text and is not applied.
 */
// speechDesign: how the sentence labels are asked ('axes-isolated', the default, or 'split-isolated': egdesk-speech-grounding.mjs); anything else is the default.
export async function judgeTurnWrite({ message, candidates = [], client, askedAt = null, signal, timeoutMs = 3000, maxCandidates = 8, targetDesign = 'choice', speechDesign = 'axes-isolated', splitWording = null } = {}) {
  const design = WRITE_SPEECH_DESIGNS.includes(speechDesign) ? speechDesign : 'axes-isolated'
  // The two-step hybrid's second step uses the measured per-predicate choice (SPLIT_WORDING_CHOICE: v2, own v3) unless a wording is given;
  // every other design keeps v1 unless asked (L7 c24, Main's rule after terse-record-v1).
  const wording = SPLIT_WORDINGS.includes(splitWording) ? splitWording : isHybridTwoStep(design) ? 'v2' : 'v1'
  const safeMaxCandidates = Number.isSafeInteger(maxCandidates) && maxCandidates >= 0 ? Math.min(maxCandidates, 64) : 8
  const safeTimeoutMs = safeDecisionTimeout(timeoutMs, 3000)
  const pages = (Array.isArray(candidates) ? candidates : []).slice(0, safeMaxCandidates)
  const spans = speechSegments(message)
  const none = (reason, extra = {}) => ({ proposal: { op: 'none', reason }, receipt: { reason, ...extra } })
  if (!client || typeof message !== 'string' || !message.trim()) return none('not_configured')
  if (signal?.aborted) return none('judge_failed', { code: 'aborted' })
  if (targetDesign === 'about') return judgeWriteAbout({ message, pages, spans, client, askedAt, signal, timeoutMs: safeTimeoutMs, none, design, wording })
  const options = [...pages.map((p, i) => ({ value: stableAlias(i), description: `Record this as a status change of page ${stableAlias(i)}.` })),
    { value: 'new', description: 'Add a new page for this message.' }, { value: 'none', description: 'Do not add anything.' },
    { value: 'unsure', description: 'The options do not fit, or it cannot be told.' }]
  const questions = [choiceQuestion('tw_target', 'Where should this message be recorded?', options),
    choiceQuestion('tw_status', 'If the message says anything about the state of a plan or task, what state does it give?', [
      { value: 'done', description: 'It was carried out, finished or settled.' }, { value: 'plan', description: 'It is intended or scheduled, not done.' },
      { value: 'unknown', description: 'The message gives no state, or it cannot be told.' }]),
    ...pages.map((_, i) => predicateQuestion(`tw_link_${i}`, `If a new page is added, is it about the same task or case as page ${stableAlias(i)}?`)),
    ...speechDesignQuestions(design, spans, message)]
  const input = [{ role: 'developer', content: WRITE_RULES },
    { role: 'user', content: `Candidate pages:\n${pages.length ? pages.map((p, i) => pageBlock(stableAlias(i), p, 500)).join('\n\n') : '(none)'}` },
    { role: 'user', content: `${clockLine(askedAt)}\nMessage:\n${message}` }]
  let result
  try { result = await client.decide({ input, questions, timeoutMs: safeTimeoutMs, signal }) } catch (error) { return none('judge_failed', { code: error?.code ?? 'unreachable' }) }
  const speechAnswers = await secondLabelStep({ design, wording, answers: result.answers, spans, message, input, client, signal, timeoutMs: safeTimeoutMs })
  const target = readChoice(result.answers, 'tw_target', { minConfidence: 0.75, minMargin: 0.2 })
  // One entry per sentence that got at least one label above its bar: offsets and label words only, never text, scores or runner-ups.
  const installed = speechDesignInterpretations(design, speechAnswers.answers, spans)
  const labels = mergedLabels(installed)
  const rec = recordFromLabels(labels)
  const said = readChoice(result.answers, 'tw_status', { minConfidence: 0.75, minMargin: 0.2 })
  if (said.state === 'accepted' && (said.value === 'done' || said.value === 'plan')) rec.status = said.value // a three-way state question; the axes decide time and provenance
  // Numbers only (never the option labels): the winner and runner-up probabilities and how many options there were.
  const rows = (Array.isArray(result.answers?.tw_target?.probabilities) ? result.answers.tw_target.probabilities : []).map(r => r?.probability).filter(Number.isFinite).sort((x, y) => y - x)
  const receipt = { target: { value: target.state === 'accepted' ? target.value : null, confidence: target.confidence, margin: target.margin, top: rows[0] ?? null, second: rows[1] ?? null, options: options.length }, labels, spans: installed, sentences: spans.length, status: said.state === 'accepted' ? said.value : null, usage: result.usage ?? null, questions: questions.length }
  if (target.state !== 'accepted' || target.value === 'none' || target.value === 'unsure') return { proposal: { op: 'none', reason: target.state !== 'accepted' ? 'target_undecided' : target.value === 'none' ? 'not_recorded' : 'unsure' }, receipt }
  if (!rec.recordable) return { proposal: { op: 'none', reason: 'question' }, receipt }
  const spokenAt = safeIsoEpoch(askedAt)
  if (target.value === 'new') {
    if (rec.slice === 'unknown') return { proposal: { op: 'none', reason: 'time_slice_unclear' }, receipt }
    const links = pages.map((p, i) => ({ p, i })).filter(({ i }) => ternary(result.answers?.[`tw_link_${i}`]).state === 'yes').map(({ p }) => ({ type: 'same_task', to: p.id }))
    return { proposal: { op: 'new_page', time: { slice: rec.slice }, status: rec.status, provenance: rec.provenance, links, spokenAt }, receipt }
  }
  const index = pages.findIndex((_, i) => stableAlias(i) === target.value)
  const page = pages[index]
  if (!page) return { proposal: { op: 'none', reason: 'target_unknown' }, receipt }
  if (rec.status !== 'plan' && rec.status !== 'done') return { proposal: { op: 'none', reason: 'status_unclear' }, receipt }
  return { proposal: { op: 'update_status', pageId: page.id, baseRevision: page.revision, proposedStatus: rec.status, time: { slice: readingSlice(rec, rec.status) }, provenance: rec.provenance, spokenAt }, receipt }
}

// The 'about' design of judgeTurnWrite: same inputs, same proposal shapes. Differences: the target is derived (deriveWriteTarget); a
// correction of a record is a pending reading "superseded" on that record, plus (followUp) a page for the correcting utterance that
// supersedes it, which the host stores only where it may store an utterance page at all.
async function judgeWriteAbout({ message, pages, spans, client, askedAt, signal, timeoutMs, none, design = 'axes-isolated', wording = 'v1' }) {
  const questions = [
    choiceQuestion('tw_status', 'What does the message say about the state of a plan, task or recorded detail?', [
      { value: 'done', description: 'It was carried out, finished or settled.' }, { value: 'plan', description: 'It is intended or scheduled, not done.' },
      { value: 'corrected', description: 'A recorded detail is wrong or has changed, and the message gives the detail that replaces it.' },
      { value: 'unknown', description: 'The message gives none of these, or it cannot be told.' }]),
    ...pages.map((_, i) => predicateQuestion(`tw_about_${i}`, `Is this message about the very record ${stableAlias(i)}: does it report on, complete, change or correct what ${stableAlias(i)} itself records?`)),
    ...speechDesignQuestions(design, spans, message)]
  const input = [{ role: 'developer', content: ABOUT_RULES },
    { role: 'user', content: `Stored records:\n${pages.length ? pages.map((p, i) => pageBlock(stableAlias(i), p, 500)).join('\n\n') : '(none)'}` },
    { role: 'user', content: `${clockLine(askedAt)}\nMessage:\n${message}` }]
  // Which stored records a NEW page belongs with is asked only when a new page is really going to be proposed (a status change of an
  // existing record needs no links): a second, small request with the same records. If it fails the page simply has no links.
  let linkCalls = 0
  const related = async skip => {
    const asked = pages.map((p, i) => ({ p, i })).filter(({ i }) => i !== skip)
    if (!asked.length) return []
    linkCalls++
    try {
      const linked = await client.decide({ input, questions: asked.map(({ i }) => predicateQuestion(`tw_link_${i}`, `Does this message belong to the same task or case as record ${stableAlias(i)}, whether or not it is about that record itself?`)), timeoutMs, signal })
      return asked.filter(({ i }) => ternary(linked.answers?.[`tw_link_${i}`]).state === 'yes').map(({ p }) => ({ type: 'same_task', to: p.id }))
    } catch { return [] }
  }
  let result
  try { result = await client.decide({ input, questions, timeoutMs, signal }) } catch (error) { return none('judge_failed', { code: error?.code ?? 'unreachable' }) }
  const abouts = pages.map((_, i) => ternary(result.answers?.[`tw_about_${i}`]))
  const derived = deriveWriteTarget(abouts)
  const speechAnswers = await secondLabelStep({ design, wording, answers: result.answers, spans, message, input, client, signal, timeoutMs })
  const installed = speechDesignInterpretations(design, speechAnswers.answers, spans)
  const labels = mergedLabels(installed)
  const rec = recordFromLabels(labels)
  const said = readChoice(result.answers, 'tw_status', { minConfidence: 0.75, minMargin: 0.2 })
  const state = said.state === 'accepted' ? said.value : null
  if (state === 'done' || state === 'plan') rec.status = state
  // Numbers only: each record's probability of being the one, never a title or an option label.
  const receipt = { design: 'about', target: { value: derived.target === 'new' ? 'new' : derived.target === null ? null : stableAlias(derived.target), reason: derived.reason, about: abouts.map(a => a.p), options: pages.length },
    labels, spans: installed, sentences: spans.length, status: state, usage: result.usage ?? null, questions: questions.length, ...(speechAnswers.second ? { speechSecond: speechAnswers.second } : {}) }
  if (derived.target === null) return { proposal: { op: 'none', reason: derived.reason }, receipt }
  if (!rec.recordable) return { proposal: { op: 'none', reason: 'question' }, receipt }
  const spokenAt = safeIsoEpoch(askedAt)
  if (derived.target === 'new') {
    if (rec.slice === 'unknown') return { proposal: { op: 'none', reason: 'time_slice_unclear' }, receipt }
    const links = await related(-1)
    return { proposal: { op: 'new_page', time: { slice: rec.slice }, status: rec.status, provenance: rec.provenance, links, spokenAt }, receipt: { ...receipt, linkCalls } }
  }
  const page = pages[derived.target]
  if (state === 'corrected') {
    // The record is reported as outdated in a detail. The reading says only that (pending, like any reading); the new detail is the
    // person's own sentence, kept as its own page that supersedes the record where an utterance page may be stored.
    // When the sentence's own time cannot be read, the correction stands in the time of the record it corrects (it is about the same thing).
    const slice = rec.slice !== 'unknown' ? rec.slice : ['past', 'present', 'planned', 'hypothetical'].includes(page.time.slice) ? page.time.slice : null
    if (!slice) return { proposal: { op: 'none', reason: 'time_slice_unclear' }, receipt }
    const followUp = { op: 'new_page', time: { slice }, status: rec.status, provenance: rec.provenance, links: [{ type: 'supersedes', to: page.id }, ...(await related(derived.target))], spokenAt }
    return { proposal: { op: 'update_status', pageId: page.id, baseRevision: page.revision, proposedStatus: 'superseded', time: { slice }, provenance: rec.provenance, spokenAt }, followUp, receipt: { ...receipt, linkCalls } }
  }
  if (rec.status !== 'plan' && rec.status !== 'done') return { proposal: { op: 'none', reason: 'status_unclear' }, receipt }
  return { proposal: { op: 'update_status', pageId: page.id, baseRevision: page.revision, proposedStatus: rec.status, time: { slice: readingSlice(rec, rec.status) }, provenance: rec.provenance, spokenAt }, receipt }
}

const OPS = new Set(['none', 'new_page', 'update_status'])
// What a pending reading may say about a record: its state, or that a later detail replaced it (a correction).
const READING_STATUS = new Set(['plan', 'done', 'superseded'])
const STATUS = new Set(['plan', 'done'])
const SLICES = new Set(['past', 'present', 'planned', 'hypothetical'])
// agent_note: the host's own record (a finished browser task), not something the person said; stored with by: 'browser_task'.
const KINDS = new Set(['utterance', 'reported_by_other', 'agent_note'])
// Numeric revisions count up; any other revision (a store's own hash) gets a ".rN" counter, which stays inside the wiki's revision alphabet.
const nextRevision = revision => (/^\d+$/.test(revision) ? String(Number(revision) + 1) : /\.r\d+$/.test(revision) ? revision.replace(/\.r(\d+)$/, (_, n) => `.r${Number(n) + 1}`) : `${revision}.r1`)
const writerKey = (scope, kind, operationId) => JSON.stringify([scope?.writeScope ?? '', kind, operationId])
const fingerprint = (proposal, message) => sha256Hex(JSON.stringify([proposal, createHash('sha256').update(String(message ?? '')).digest('hex')]))

/**
 * createWikiWriter(wiki, { enabled = false, canWrite, acceptStatus, idFor })
 * The only place a proposal becomes a stored page. Off by default. Checks, in order: flag, strict re-validation of the
 * proposal (the judge's shape is never trusted), the host's write permission for that page/scope, the revision the judge
 * saw, idempotency by operationId. A status change is stored as a PENDING reading on the page, apart from its status, and
 * NEVER promotes by itself. The only way to a status is promote(): the host rule "the person's own later explicit confirmation"
 * (documented below). `acceptStatus` is accepted for backward compatibility and deliberately ignored: no policy callback can
 * auto-promote a model's reading. The body of a new page is the person's own message text, supplied by the host; the judge never writes text.
 */
export function createWikiWriter(wiki, { enabled = false, canWrite = () => false, acceptStatus = () => false, idFor = null, persist = null } = {}) {
  const done = new Map()
  return {
    // from: the local conversation the reading was heard in (kept beside the stored reading, never on the page), so deleting that
    // conversation can withdraw a reading still pending (L2 c17). Optional; without it nothing changes.
    apply(proposal, { message = null, messageRef = null, scope = null, operationId = null, from = null } = {}) {
      if (enabled !== true) return { status: 'disabled' }
      if (!record(proposal) || !OPS.has(proposal.op)) return { status: 'invalid' }
      if (proposal.op === 'none') return { status: 'noop' }
      if (typeof operationId !== 'string' || !operationId) return { status: 'invalid', reason: 'operation_id_required' }
      const print = fingerprint(proposal, message)
      const key = writerKey(scope, 'apply', operationId)
      const earlier = done.get(key)
      if (earlier) return earlier.print === print ? { ...earlier.receipt, replay: true } : { status: 'conflict', reason: 'operation_reused' }
      const finish = receipt => { if (receipt.status === 'stored' || receipt.status === 'recorded_pending' || receipt.status === 'status_updated') done.set(key, { print, receipt }); return receipt }
      const provenance = proposal.provenance
      if (!KINDS.has(provenance?.kind) || (provenance.basis !== undefined && !PROVENANCE_BASES.includes(provenance.basis))) return { status: 'invalid', reason: 'provenance' }
      if (!SLICES.has(proposal.time?.slice)) return { status: 'invalid', reason: 'time_slice' }
      try {
        if (proposal.op === 'update_status') {
          const page = wiki.pages.get(proposal.pageId)
          if (!page || !READING_STATUS.has(proposal.proposedStatus) || typeof proposal.baseRevision !== 'string') return { status: 'invalid' }
          if (canWrite({ op: 'update_status', page, scope }) !== true) return { status: 'denied' }
          if (page.revision !== proposal.baseRevision) return { status: 'conflict', reason: 'revision_changed', currentRevision: page.revision }
          const reading = { status: proposal.proposedStatus, state: 'pending', basis: provenance.basis ?? null, ...(typeof proposal.spokenAt === 'string' ? { spokenAt: proposal.spokenAt } : {}) }
          const revision = nextRevision(page.revision)
          const stored = reading
          // Persist first: a store that cannot keep the reading means nothing changed.
          if (typeof persist === 'function') persist({ kind: 'reading', pageId: page.id, sourceRevision: page.revision.replace(/\.r\d+$/, ''), reading: stored, revision, ...(typeof from === 'string' && from ? { from } : {}) })
          const patched = wiki.patch(page.id, { statusReadings: [...page.statusReadings, stored], revision })
          if (!patched) return { status: 'invalid', reason: 'write_failed' }
          return finish({ status: 'recorded_pending', pageId: page.id, revision })
        }
        // new_page
        if (typeof message !== 'string' || !message.trim() || message.length > 2000) return { status: 'invalid', reason: 'message_required' }
        if (canWrite({ op: 'new_page', page: null, scope }) !== true) return { status: 'denied' }
        const id = typeof idFor === 'function' ? idFor({ operationId, scope })
          : provenance.kind === 'agent_note' && operationId.startsWith('browser-task:') ? `browser-task/${operationId.slice(13).replace(/[^A-Za-z0-9._-]/g, '-')}` : `memo/${sha256Hex(key).slice(0, 16)}`
        const links = (Array.isArray(proposal.links) ? proposal.links : []).filter(l => record(l) && wiki.pages.has(l.to) && allowsPage(wiki.pages.get(l.to), scope))
        if (wiki.pages.has(id)) return { status: 'conflict', reason: 'page_exists' }
        // messageRef: the person's words already live in the chat store under this reference, so the page keeps the reference, not another copy.
        const viaRef = typeof messageRef === 'string' && messageRef.trim() !== ''
        // time.at only where the proposer knows the date of the event itself (a Browser task's run); an utterance's event date is never computed.
        const at = typeof proposal.time.at === 'string' && /^\d{4}-\d{2}-\d{2}/.test(proposal.time.at) && !Number.isNaN(Date.parse(proposal.time.at)) ? proposal.time.at : null
        const raw = { id, title: compactText(message, 40), body: message, revision: '1', ...(viaRef ? { ref: messageRef } : {}), time: { slice: proposal.time.slice, ...(at ? { at } : {}) },
          provenance: { kind: provenance.kind, by: provenance.kind === 'agent_note' ? 'browser_task' : 'user', ...(provenance.basis ? { basis: provenance.basis } : {}) }, status: STATUS.has(proposal.status) ? proposal.status : 'unknown',
          scope: scope?.writeScope ?? null, ...(typeof proposal.spokenAt === 'string' ? { spokenAt: proposal.spokenAt } : {}), links }
        if (typeof persist === 'function') persist({ kind: 'page', page: raw, viaRef })
        const page = wiki.add(raw)
        if (!page) return { status: 'invalid', reason: 'write_failed' }
        return finish({ status: 'stored', pageId: page.id, revision: page.revision })
      } catch { return { status: 'invalid', reason: 'write_failed' } }
    },
    /**
     * promote(pageId, { scope, confirmation, operationId }) — the ONE host rule that turns a pending reading into the page's status:
     * the person's own later, explicit confirmation. `confirmation` must be { by: 'user', at: ISO } where `at` is after the reading was
     * made (the person confirms something they have seen, not something said in the same breath), and the host must have captured it from
     * a real user action (this function cannot check that; it only refuses anything that is not literally by: 'user'). The model's score,
     * the judge, another agent or a policy callback cannot promote. The real user action may be a message of the person: the host may
     * read that message as a confirmation of a note the person was told about (egdesk-record-confirmation.mjs); what promotes is still
     * the person's message, and a message that does not answer the note never does. The latest pending reading is the one promoted; the status is the
     * reading's own (plan or done), the revision moves, the accepted reading replaces the pending one.
     */
    promote(pageId, { scope = null, confirmation = null, operationId = null } = {}) {
      if (enabled !== true) return { status: 'disabled' }
      if (typeof operationId !== 'string' || !operationId) return { status: 'invalid', reason: 'operation_id_required' }
      const key = writerKey(scope, 'promote', operationId)
      const earlier = done.get(key)
      const print = sha256Hex(JSON.stringify([pageId, confirmation?.by ?? null, confirmation?.at ?? null]))
      if (earlier) return earlier.print === print ? { ...earlier.receipt, replay: true } : { status: 'conflict', reason: 'operation_reused' }
      try {
        const page = wiki.pages.get(pageId)
        if (!page) return { status: 'invalid' }
        if (!record(confirmation) || confirmation.by !== 'user' || typeof confirmation.at !== 'string' || Number.isNaN(Date.parse(confirmation.at))) return { status: 'invalid', reason: 'user_confirmation_required' }
        if (canWrite({ op: 'promote', page, scope }) !== true) return { status: 'denied' }
        const index = page.statusReadings.map(r => r.state).lastIndexOf('pending')
        if (index < 0) return { status: 'invalid', reason: 'no_pending_reading' }
        const reading = page.statusReadings[index]
        if (typeof reading.spokenAt === 'string' && !(Date.parse(confirmation.at) > Date.parse(reading.spokenAt))) return { status: 'invalid', reason: 'confirmation_not_later' }
        const accepted = { ...reading, state: 'accepted', confirmedAt: confirmation.at }
        const revision = nextRevision(page.revision)
        if (typeof persist === 'function') persist({ kind: 'reading', pageId: page.id, sourceRevision: page.revision.replace(/\.r\d+$/, ''), reading: accepted, revision })
        const readings = page.statusReadings.map((r, i) => (i === index ? accepted : r))
        if (!wiki.patch(page.id, { statusReadings: readings, revision, status: accepted.status })) return { status: 'invalid', reason: 'write_failed' }
        const receipt = { status: 'status_updated', pageId: page.id, revision }
        done.set(key, { print, receipt })
        return receipt
      } catch { return { status: 'invalid', reason: 'write_failed' } }
    },
    /**
     * reject(pageId, { scope, objection, operationId }) — the person said the note is not so. The latest pending reading is withdrawn
     * (kept as 'rejected', so it is known that it was reported and refused); the page's status is NOT touched. Same authority as
     * promote: objection must be { by: 'user', at: ISO } later than the reading.
     */
    reject(pageId, { scope = null, objection = null, operationId = null } = {}) {
      if (enabled !== true) return { status: 'disabled' }
      if (typeof operationId !== 'string' || !operationId) return { status: 'invalid', reason: 'operation_id_required' }
      const key = writerKey(scope, 'reject', operationId)
      const earlier = done.get(key)
      const print = sha256Hex(JSON.stringify([pageId, objection?.by ?? null, objection?.at ?? null]))
      if (earlier) return earlier.print === print ? { ...earlier.receipt, replay: true } : { status: 'conflict', reason: 'operation_reused' }
      try {
        const page = wiki.pages.get(pageId)
        if (!page) return { status: 'invalid' }
        if (!record(objection) || objection.by !== 'user' || typeof objection.at !== 'string' || Number.isNaN(Date.parse(objection.at))) return { status: 'invalid', reason: 'user_objection_required' }
        if (canWrite({ op: 'reject', page, scope }) !== true) return { status: 'denied' }
        const index = page.statusReadings.map(r => r.state).lastIndexOf('pending')
        if (index < 0) return { status: 'invalid', reason: 'no_pending_reading' }
        const reading = page.statusReadings[index]
        if (typeof reading.spokenAt === 'string' && !(Date.parse(objection.at) > Date.parse(reading.spokenAt))) return { status: 'invalid', reason: 'objection_not_later' }
        const rejected = { ...reading, state: 'rejected', rejectedAt: objection.at }
        const revision = nextRevision(page.revision)
        if (typeof persist === 'function') persist({ kind: 'reading', pageId: page.id, sourceRevision: page.revision.replace(/\.r\d+$/, ''), reading: rejected, revision })
        if (!wiki.patch(page.id, { statusReadings: page.statusReadings.map((r, i) => (i === index ? rejected : r)), revision })) return { status: 'invalid', reason: 'write_failed' }
        const receipt = { status: 'reading_withdrawn', pageId: page.id, revision }
        done.set(key, { print, receipt })
        return receipt
      } catch { return { status: 'invalid', reason: 'write_failed' } }
    },
  }
}

/**
 * prepareTurnMemory({ message, wiki, client, scope, askedAt, position, delivered, threadKey, live, budget, ontologyWrite, deadlineMs, packetFirst })
 * Flag `ontologyWrite` (default false): whether the per-turn write judgment runs at all.
 * -> { position, triage, memory, packet, nextDelivered(), judgeWrite() -> Promise<{ proposal, receipt }> | null }
 * judgeWrite is a thunk so the host can run it after the answer started: the packet does not depend on it.
 * deadlineMs (optional, from this call): the time the packet may take. The loop stops itself and returns what it has (memory.partial).
 * packetFirst (optional, first turn only): return as soon as the packet is ready; the triage that only decides recording keeps running and is
 *   awaited inside judgeWrite (triage is then null in the result and `triageLater` is its promise). It is not bound by the packet deadline.
 */
export async function prepareTurnMemory({ message, wiki, client, scope = null, askedAt = null, position, delivered = null, threadKey = null, live = null, budget = {}, ontologyWrite = false, skipOnNeed = true, heldExcerpts = true, signal, deadlineMs = null, packetFirst = false, clock = REAL_CLOCK, extraQuestions = [], extraEvidence = '', writeTarget = TURN_MEMORY_WRITE_TARGET, previous = null, speechDesign = 'axes-isolated', splitWording = null, ruleSet = 'default', previousReply = null } = {}) {
  const baseClock = clock && typeof clock.now === 'function' ? clock : REAL_CLOCK
  const safeClock = {
    ...baseClock,
    now: () => { try { const v = baseClock.now(); return typeof v === 'number' && Number.isFinite(v) ? v : Date.now() } catch { return Date.now() } },
    setTimer: typeof baseClock.setTimer === 'function' ? (fn, ms) => baseClock.setTimer(fn, ms) : REAL_CLOCK.setTimer,
    clearTimer: typeof baseClock.clearTimer === 'function' ? handle => baseClock.clearTimer(handle) : REAL_CLOCK.clearTimer,
  }
  // The deadline is ONE point on ONE clock, fixed here. Everything below asks that clock; a timer only wakes the wait up.
  const deadlineAt = Number.isFinite(deadlineMs) ? safeClock.now() + Math.max(0, deadlineMs) : null
  const remaining = () => (deadlineAt === null ? null : Math.max(0, deadlineAt - safeClock.now()))
  const loopBudget = () => (deadlineAt === null ? budget : { ...budget, deadlineAt })
  const minCallMs = Number.isFinite(budget?.minCallMs) && budget.minCallMs >= 0 ? budget.minCallMs : MIN_CALL_MS
  const pos = position?.kind === 'mid' ? position : { kind: 'first', reason: position?.reason ?? 'unspecified' }
  const receipts = usableReceipts(delivered, pos, threadKey)
  const heldPages = Object.keys(receipts.pages ?? {}).map(id => wiki.pages.get(id)).filter(p => p && allowsPage(p, scope))
  // Held AND unchanged: the receipt's revision and content key still match the page as it is now (the loop's own test of "already delivered").
  const heldUnchanged = heldPages.filter(p => Object.hasOwn(receipts.pages, p.id) && receipts.pages[p.id]?.revision === p.revision && receipts.pages[p.id]?.hash === (p.contentKey ?? sha256Hex(p.body)))
  const heldSame = heldUnchanged.map(p => p.id)
  const heldDigest = heldExcerpts !== false ? heldUnchanged.map(p => ({ title: p.title, status: p.status, excerpt: p.body })) : null
  // Mid-session triage also sees what else is stored (titles only). The first-turn triage only decides recording, so it does not carry the list.
  const heldIds = new Set(heldSame)
  const stored = pos.kind === 'mid' ? [...wiki.pages.values()].filter(p => !heldIds.has(p.id) && allowsPage(p, scope)).map(p => ({ title: p.title, time: p.time.slice, status: p.status })) : null
  // A triage that gates the fetch (mid-session) is bound by the packet deadline; one that only decides recording (first turn) is not.
  // Without a deadline the old 2 s limit stays. A cold first request took 1.6-2.2 s in the real runs, so a deadline run allows up to 4 s.
  const triageTimeout = () => (remaining() === null ? 2000 : pos.kind === 'mid' ? Math.max(1, Math.min(4000, Math.ceil(remaining()))) : 4000)
  const triageCall = () => triageTurn({ message, heldTitles: heldUnchanged.map(p => p.title), heldDigest, stored, live: pos.kind === 'mid' ? live : null, client, askedAt, signal, timeoutMs: triageTimeout(), ruleSet, previousReply, extraQuestions, extraEvidence })
  let triage, memory, triageLater = null
  if (pos.kind === 'mid') {
    // Under a deadline: a triage that cannot be asked in what is left, or has not answered when the clock reaches the deadline, is cut. The
    // deadline is then authoritative: NO fetch is started after it (not even when a clock or timer reading says a moment is left). The old
    // code cut with a timer and asked the clock what was left; a timer can fire up to a millisecond early, and that leftover started a fetch.
    let cutByDeadline = false
    const cut = () => { cutByDeadline = true; return { status: 'fallback', reason: 'timeout', courtesy: { state: 'unknown', p: null }, need: { state: 'unknown', p: null }, recall: { state: 'unknown', p: null }, record: { state: 'unknown', p: null }, catalog: null, usage: null } }
    triage = deadlineAt === null ? await triageCall() : remaining() < minCallMs ? cut() : await settleBefore(triageCall(), deadlineAt, safeClock).catch(cut)
    // A decided courtesy "yes" skips the fetch. A decided need "no" skips it too, but only when ALL of these hold: the held pages' content was shown
    // (titles alone gave a wrong need 0.02 for T4), the complete list of the other stored pages was shown, and recall is a decided "no" (a request to
    // go over earlier material cannot be judged covered from a few held pages: the j-mid wrong skip). Anything else fetches: a wrong skip loses
    // material, a needless fetch only costs tokens.
    memory = cutByDeadline ? { status: 'empty', partial: true, reason: 'deadline', packet: null, picks: [], calls: 0, receipts: { mode: 'next', calls: 0, skippedDelivered: [], deadlineHit: true }, nextDelivered: () => receipts }
      : triageSkipsFetch(triage, { skipOnNeed, heldExcerpts }) ? { status: 'skipped', reason: 'nothing_needed', packet: null, picks: [], calls: 0, receipts: { mode: 'next', calls: 0, skippedDelivered: [] }, nextDelivered: () => receipts }
      : ruleSet === 'action' && triage?.action?.state === 'yes' ? { status: 'skipped', reason: 'action_request', packet: null, picks: [], calls: 0, receipts: { mode: 'next', calls: 0, skippedDelivered: [] }, nextDelivered: () => receipts }
      : await reconstructMemory({ message, wiki, client, scope, askedAt, delivered: receipts, budget: loopBudget(), signal, clock: safeClock, mode: 'next', live, previous, ruleSet })
  } else if (packetFirst === true) {
    triageLater = ontologyWrite ? triageCall() : null
    triage = null
    memory = await reconstructMemory({ message, wiki, client, scope, askedAt, delivered: receipts, budget: loopBudget(), signal, clock: safeClock, mode: 'first', ruleSet })
  } else {
    ;[triage, memory] = await Promise.all([ontologyWrite ? triageCall() : Promise.resolve(null),
      reconstructMemory({ message, wiki, client, scope, askedAt, delivered: receipts, budget: loopBudget(), signal, clock: safeClock, mode: 'first', ruleSet })])
    // first turn: the fetch ran beside the triage; for a decided action request its pages are not sent (the packet-first path cannot wait)
    if (ruleSet === 'action' && triage?.action?.state === 'yes') memory = { status: 'skipped', reason: 'action_request', packet: null, picks: [], calls: memory.calls ?? 0, receipts: { mode: 'first', calls: memory.calls ?? 0, skippedDelivered: [] }, nextDelivered: () => receipts }
  }
  // What the model holds is known from the receipts, whether or not the fetch ran (a skipped fetch has no skippedDelivered list).
  const heldNow = [...new Set([...heldPages.map(p => p.id), ...(memory.receipts?.skippedDelivered ?? [])])]
  const nextDelivered = () => ({ ...memory.nextDelivered(), threadKey })
  let judgeWrite = null
  const writeCandidates = () => writeCandidateOrder({ message, picks: memory.picks.map(p => p.id), held: heldNow, previous, pages: wiki.pages, scope })
  if (ontologyWrite === true && triageLater) {
    // The recording triage is still running: the thunk waits for it, and judges only when it says the turn is worth recording.
    judgeWrite = async () => {
      const late = await triageLater
      if (late?.record?.state !== 'yes') return { proposal: { op: 'none', reason: 'not_worth_recording' }, receipt: { triage: late } }
      const judged = await judgeTurnWrite({ message, candidates: writeCandidates(), client, askedAt, signal, targetDesign: writeTarget, speechDesign, splitWording })
      return { ...judged, receipt: { ...judged.receipt, triage: late } }
    }
  } else if (ontologyWrite === true && triage?.record?.state === 'yes') {
    judgeWrite = () => judgeTurnWrite({ message, candidates: writeCandidates(), client, askedAt, signal, targetDesign: writeTarget, speechDesign, splitWording })
  }
  return { position: pos, triage, ...(triageLater ? { triageLater } : {}), memory, packet: memory.packet ?? null, held: heldSame, nextDelivered, judgeWrite,
    writeSkipped: ontologyWrite !== true ? 'flag_off' : triageLater ? null : triage?.record?.state !== 'yes' ? 'not_worth_recording' : null }
}

// ---- the turn's memory materials as DATA (for system judges and other consumers; the packet text is for the answering model) ----
export const MATERIAL_KINDS = Object.freeze(['board', 'source', 'ontology', 'timeline', 'utterance', 'conversation', 'page'])
export const MATERIAL_LINK_TYPES = Object.freeze(['same_task', 'follows_from', 'decided_in', 'supersedes', 'refers_to', 'superseded_by'])
export const MATERIAL_LIMITS = Object.freeze({ max: 12, hardMax: 24, excerptChars: 400, maxExcerptChars: 2400, titleChars: 160, links: 8 })
const materialKind = page => (typeof page.ref === 'string' && page.ref.startsWith('chat-message:') ? 'utterance' : typeof page.ref === 'string' && page.ref.startsWith('chat-pair:') ? 'conversation'
  : page.id.startsWith('board:') ? 'board' : page.id.startsWith('selected:') ? 'source' : page.id.startsWith('ontology-snapshot:') ? 'timeline' : page.id.startsWith('ontology:') ? 'ontology' : 'page')
// A random secret of this process: material keys cannot be computed outside it and change when the bridge restarts.
const MATERIAL_SECRET = randomBytes(32)
const materialKey = id => createHmac('sha256', MATERIAL_SECRET).update(id).digest('hex').slice(0, 32)
const dateOf = value => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value)) ? value.slice(0, 10) : null)
const acceptedAt = page => (Array.isArray(page.statusReadings) ? page.statusReadings.filter(r => r?.state === 'accepted' && r.status === page.status).at(-1)?.confirmedAt ?? null : null)
const bounded = (value, fallback, low, high) => (Number.isSafeInteger(value) ? Math.min(high, Math.max(low, value)) : fallback)
const safeSlice = (value, max) => {
  if (typeof value !== 'string' || !Number.isFinite(max) || max <= 0) return ''
  if (value.length <= max) return value
  let end = Math.floor(max)
  if (end > 0 && end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff && value.charCodeAt(end) >= 0xdc00 && value.charCodeAt(end) <= 0xdfff) end--
  return value.slice(0, end)
}

// The pages of one turn's materials, in order: this turn's packet first (when it was attached), then the held ones. Permission per page.
function materialRows(result, wiki, { scope, attached, max }) {
  if (!result || !wiki?.pages || typeof wiki.links !== 'function') return null
  const limit = bounded(max, MATERIAL_LIMITS.max, 0, MATERIAL_LIMITS.hardMax)
  const fresh = attached === true && result.memory?.status === 'ready' ? Object.keys(result.memory.delivered ?? {}) : []
  const heldIds = [...new Set((Array.isArray(result.held) ? result.held : []).filter(id => !fresh.includes(id)))]
  const rows = []
  for (const [id, held] of [...fresh.map(id => [id, false]), ...heldIds.map(id => [id, true])]) {
    if (rows.length >= limit) break
    const page = wiki.pages.get(id)
    if (!page || !allowsPage(page, scope)) continue
    rows.push({ page, held })
  }
  return rows
}

/**
 * memoryEvidence(result, wiki, { scope, attached, chars, max }) -> the same pages as memoryMaterials, as the draft check's evidence items
 * ([{ id, kind, time, status, source, text }], see egdesk-draft-check.mjs): what the answering model has from memory on this turn, the
 * pages attached now and the pages it already holds from earlier turns of the thread, so a sentence they support is not taken as invented.
 *   A page with a guard of its own (a consent-bound utterance or conversation, or any page whose read permission can change) is given as
 *   a content-free reference (opaque): the model has it, the checker does not receive its text. Every other page as kind 'memory' with its
 *   title and body (bounded), which the draft check sends only where the run's gate allows memory (egress.filterEvidence).
 *   Ids are positional (mem1..n); no page id leaves here.
 */
export function memoryEvidence(result, wiki, { scope = null, attached = true, chars = 1200, max = MATERIAL_LIMITS.max } = {}) {
  try {
    const rows = materialRows(result, wiki, { scope, attached, max })
    if (!rows) return []
    const size = bounded(chars, 1200, 0, MATERIAL_LIMITS.maxExcerptChars)
    return rows.map(({ page }, index) => {
      const id = `mem${index + 1}`, guarded = typeof page.mayRead === 'function' || ['utterance', 'conversation'].includes(materialKind(page))
      if (guarded) return { id, kind: 'context', time: page.time.slice, source: 'memory', opaque: true }
      const body = page.body.length > size ? `${safeSlice(page.body, size).trimEnd()} […]` : page.body
      return { id, kind: 'memory', time: page.time.slice, status: page.status, source: page.provenance.kind, text: `${page.title}\n${body}` }
    })
  } catch { return [] }
}

/**
 * memoryMaterials(result, wiki, { scope, attached = true, excerptChars = 400, max = 12 }) -> frozen array, plain data only:
 *   [{ alias, kind, time: { slice, at }, provenance: { kind, by, basis }, status, statusReading?, statusPending?, title, excerpt, links: [{ type, toAlias }], held }]
 *
 * result: what prepareTurnMemory returned for this turn. wiki: the snapshot it ran on. scope: the same read scope.
 *   held false: the page is in this turn's packet (attached now). Listed first, in packet order. Left out when attached === false
 *               (the host did not send the packet), because the answering model then does not have them.
 *   held true:  the answering model already holds the page from an earlier turn of this thread (a real delivery receipt whose revision and
 *               content still match). It says NOTHING about whether the page matters for this message: nobody judged that.
 *   alias:      M1..Mn, valid inside this array only. No page id, reference, revision, score or probability leaves through here.
 *   recordedAt: YYYY-MM-DD when the record was made (a written page's creation, an utterance's time), when known. statusAt: YYYY-MM-DD when
 *               the person confirmed its current status (a promoted reading). Both only when recorded; never computed from text.
 *   status:     the recorded status. statusReading: the judge's fallible reading of the record (present only when one was accepted).
 *               statusPending: a reported status waiting for the person's confirmation. Neither is verification nor write permission.
 *   links:      between two listed materials only (toAlias always resolves). Recorded, outgoing: same_task | follows_from | decided_in |
 *               supersedes | refers_to. Derived: superseded_by (a listed, SETTLED record replaces this one now).
 *   key:        NOT part of the data: a non-enumerable property (JSON.stringify, Object.keys and spread do not carry it; read row.key).
 *               An opaque handle of the page, the same for the same page on every turn of this bridge process, different after a restart,
 *               not derivable back to the page. For joining in-process state across turns only; it must never be sent to a model.
 * Permission is checked again here, page by page (allowsPage); a page that may not be read now is absent, and so are links to it.
 */
export function memoryMaterials(result, wiki, { scope = null, attached = true, excerptChars = MATERIAL_LIMITS.excerptChars, max = MATERIAL_LIMITS.max } = {}) {
  const none = Object.freeze([])
  try {
    const rows = materialRows(result, wiki, { scope, attached, max })
    if (!rows) return none
    const chars = bounded(excerptChars, MATERIAL_LIMITS.excerptChars, 0, MATERIAL_LIMITS.maxExcerptChars)
    const picks = new Map((Array.isArray(result.memory?.picks) ? result.memory.picks : []).map(pick => [pick.id, pick]))
    const aliasOf = new Map(rows.map((row, index) => [row.page.id, `M${index + 1}`]))
    return Object.freeze(rows.map(({ page, held }) => {
      const pick = picks.get(page.id)
      const pending = Array.isArray(page.statusReadings) ? page.statusReadings.filter(r => r?.state === 'pending').at(-1)?.status ?? null : null
      const links = []
      for (const link of wiki.links(page.id)) { if (links.length >= MATERIAL_LIMITS.links) break; if (aliasOf.has(link.to)) links.push(Object.freeze({ type: link.type, toAlias: aliasOf.get(link.to) })) }
      // Derived, not recorded: the listed pages that REPLACE this one now (a settled record that supersedes it). A plan that will supersede it
      // is not a replacement yet, so it shows only as that plan's own 'supersedes' link.
      for (const by of typeof wiki.supersededBy === 'function' ? wiki.supersededBy(page.id) : []) { if (links.length >= MATERIAL_LIMITS.links) break; if (aliasOf.has(by)) links.push(Object.freeze({ type: 'superseded_by', toAlias: aliasOf.get(by) })) }
      return Object.freeze(Object.defineProperty({ alias: aliasOf.get(page.id), kind: materialKind(page),
        time: Object.freeze({ slice: page.time.slice, at: typeof page.time.at === 'string' ? page.time.at.slice(0, 10) : null }),
        provenance: Object.freeze({ kind: page.provenance.kind, by: page.provenance.by ?? null, basis: page.provenance.basis ?? null }),
        status: page.status, ...(!held && typeof pick?.statusRead === 'string' ? { statusReading: pick.statusRead } : {}), ...(typeof pending === 'string' ? { statusPending: pending } : {}),
        // recordedAt: when the record was made (a written page's creation, an utterance's time); statusAt: when its status was confirmed by the person
        ...(dateOf(page.spokenAt) ? { recordedAt: dateOf(page.spokenAt) } : {}), ...(dateOf(acceptedAt(page)) ? { statusAt: dateOf(acceptedAt(page)) } : {}),
        title: compactText(page.title, MATERIAL_LIMITS.titleChars), excerpt: page.body.length > chars ? `${safeSlice(page.body, chars).trimEnd()} […]` : page.body,
        links: Object.freeze(links), held }, 'key', { value: materialKey(page.id), enumerable: false }))
    }))
  } catch { return none }
}
