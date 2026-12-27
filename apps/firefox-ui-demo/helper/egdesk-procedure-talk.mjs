import { randomBytes } from 'node:crypto'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'
import { procedureFlagOn } from './egdesk-browser-procedure.mjs'
import { applyProcedureEdit } from './egdesk-browser-procedure-tools.mjs'
import { TALK_COPY } from '../overlay/resources/EGDeskProcedureView.sys.mjs'

// Flag EGDESK_PROCEDURE_BY_TALK (default off, and only together with EGDESK_BROWSER_PROCEDURES): a saved procedure is corrected by talking.
// After a turn of a conversation that ran or saved a procedure is finished, the decision model answers two questions in one request about the
// person's message: what kind of correction it asks for (procedure_edit_confirm) and which step it means (procedure_edit_step).
//   - sure enough: the edit goes through the procedure service's own update path as the next version (revision + 1) and one quiet receipt
//     line without buttons is kept ("절차 P v2: 3단계 삭제"). A receipt never carries a value.
//   - the person can take it back by talking within 3 turns (the same question offers "undo" only then).
//   - removing a step the person confirms at run time (submit, payment, delete), or switching that confirmation off, is NEVER applied from one
//     message: the person is asked once (P3), and only a later yes (a button, or the next messages) applies it. This rule is code, not judgment.
// Code decides facts only (which procedure belongs to the conversation, whether a step carries confirm, turn counts). No word list judges a message.
// What leaves for the decision model: the person's message (run_text) and, per step, its number, its closed operation name and its closed
// confirm kind; plus the number of the step the conversation's last run reached. No step label, no page text, no procedure name, no value.

export const PROCEDURE_TALK_FLAG = 'EGDESK_PROCEDURE_BY_TALK'
export const procedureTalkOn = (env = process.env) => env?.[PROCEDURE_TALK_FLAG] === 'on' && procedureFlagOn(env)
export const PROCEDURE_TALK_TURNS = 3
export { TALK_COPY as PROCEDURE_TALK_TEXT }

// Model-facing only (never shown to the person): what the engine's update tool answers while talk owns step removal and confirmation changes.
export const PROCEDURE_TALK_TOOL_NOTE = 'EG-Desk itself applies a step removal or a confirmation change from the person\'s own message right after this answer and shows the result (or one question) under it. Do not change it yourself and do not say it is done; say briefly that EG-Desk is applying it.'

export const EDIT_REMOVE = 'remove_step'
export const EDIT_ASK = 'ask_before_step'
export const EDIT_STOP_ASKING = 'stop_asking_before_step'
export const EDIT_UNDO = 'undo_last_change'
export const EDIT_YES = 'yes_to_pending_question'
export const EDIT_NO = 'no_to_pending_question'
export const EDIT_NONE = 'none'
export const STEP_NONE = 'none'
// Round n follow-up (PROCFIX). Measured with the real decision model: "방금 그 절차에서 2단계는 앞으로 빼줘" came back as stop_asking_before_step 0.50 and
// "마지막 4단계, 제출 누르는 단계는 앞으로 빼줘" as none 0.61. The old texts did not tell "leave a step out" from "no longer ask", and "앞으로" (from now on) could be
// read as a position. The texts below say so in words and give Korean example sentences. They are prompt text only: no code compares a message with them.
export const EDIT_QUESTION = [
  'What kind of lasting change to the saved Procedure does the Message ask for? Judge only the kind here, also when the step is unclear (which step is a separate question).',
  'The Message is usually Korean. Read these words this way:',
  '- "앞으로", "이제부터", "다음부터", "이제" mean "from now on" (time: every future run). They never mean a position, the front, or moving a step earlier. Steps cannot be moved or reordered here.',
  '- "빼줘", "빼", "삭제해줘", "지워줘", "없애줘", "건너뛰어" said about a step mean that the step itself goes away: remove_step. This is also the answer when that step is one the person is asked before (EG-Desk then asks the person once more by itself, so do not lower your confidence and do not answer stop_asking_before_step or none for that reason).',
  '- stop_asking_before_step is only for a Message about the asking or confirming itself ("묻지 마", "확인하지 마", "물어보지 말고 그냥 해"): the step stays and is still done, only the question before it goes away.',
  '- ask_before_step is the opposite: the step stays and the person is asked first ("물어봐줘", "확인받고 해", "그 전에 멈춰줘").',
  'The other listed options exist only when the Procedure section says so (a change that can still be taken back, or a question waiting for the person\'s yes or no).',
  'Answer none when the Message asks for no lasting change of these kinds: running the procedure, a value to fill in, this one run only ("이번만"), a question about the procedure, moving or adding a step, or another topic.',
].join('\n')
export const STEP_QUESTION = [
  'Which one step of the Procedure does the Message point at? Answer this by itself, whatever kind of change is asked (the kind is a separate question).',
  'Steps are numbered as listed in the Procedure section. A number with "단계" or "번", or an ordinal ("두 번째"), is that step number: "2단계" is step_2. "3단계 전에", "3단계 앞에서", "3단계 하기 전에" (ask or stop asking before step 3) also point at step_3: the asking sits right before that numbered step, so the number is the step. "마지막" is the last listed step and "첫" the first.',
  '"앞으로", "이제부터", "다음부터" mean "from now on" and say nothing about which step.',
  'A step may also be described by what it does, that is by its operation or by the kind of confirmation listed for it ("제출 누르는 단계" is a click step asked as submit). When a number and a description are both given, the number decides.',
  'A word that points at the current place ("여기", "이 단계", "here", "this step") means the step the last run reached, when the Procedure section names one.',
  'Answer none when the Message names no single step or the step cannot be told.',
].join('\n')
const OPTION_TEXT = Object.freeze({
  [EDIT_REMOVE]: 'Delete one step: from now on the procedure runs without that step at all. Korean examples: "2단계는 앞으로 빼줘", "세 번째 단계 삭제해줘", "마지막 단계는 이제 건너뛰어". Also the answer when the step to delete is one the person is asked before.',
  [EDIT_ASK]: 'Keep the step, and from now on stop and ask the person once before doing it. Korean examples: "3단계 전에 한 번 물어봐줘", "여기서는 확인받고 진행해".',
  [EDIT_STOP_ASKING]: 'Keep the step and still do it, but from now on do it without asking the person first. Only when the Message is about the asking itself. Korean examples: "4단계는 이제 묻지 마", "제출은 확인 없이 그냥 눌러". Never the answer for deleting or skipping a step.',
  [EDIT_UNDO]: 'Take back the change that was just made to the procedure in this conversation. Korean examples: "방금 바꾼 거 되돌려줘", "아까 그거 취소해줘".',
  [EDIT_YES]: 'The Message says yes to the waiting question. Korean examples: "응", "그렇게 해".',
  [EDIT_NO]: 'The Message says no to the waiting question. Korean examples: "아니", "그냥 둬".',
  [EDIT_NONE]: 'No lasting change of the listed kinds is asked: the Message runs the procedure, gives a value, is about this one run only, asks a question, wants a step moved or added, or is about something else.',
})
/** One step option's description: closed facts only (number, operation name, confirm kind, last, reached by the last run). */
export const stepOptionText = (step, i, count, lastStepIndex = null) => `Step ${i + 1} of ${count}: ${step.op}${step.confirm ? `, the person is asked before it (${step.confirm})` : ''}${step.person === true ? ', done by the person' : ''}${i === count - 1 && count > 1 ? ', the last step' : ''}${i === lastStepIndex ? ', the step the last run reached' : ''}.`
export const PROCEDURE_TALK_JUDGMENTS = 20
const stepValue = n => `step_${n}`
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const revisionOf = p => (Number.isInteger(p?.revision) && p.revision >= 1 ? p.revision : 1)
const PENDING_TEXT = Object.freeze(Object.assign(Object.create(null), { remove: 'remove', confirm_off: 'stop asking before' }))
const CHANGE_TEXT = Object.freeze(Object.assign(Object.create(null), { removed: 'a step was removed', confirm_on: 'asking before a step was switched on', confirm_off: 'asking before a step was switched off' }))

/** The input: closed facts of the procedure and the person's message. Never a label, a name or a value. */
export function procedureTalkInput({ message, procedure, lastStepIndex = null, undoable = null, pending = null } = {}) {
  const steps = Array.isArray(procedure?.steps) ? procedure.steps : []
  const lines = steps.map((step, i) => `${i + 1}. ${step.op}${step.confirm ? ` [the person is asked before this step: ${step.confirm}]` : ''}${step.person === true ? ' [done by the person]' : ''}`)
  const undoLabel = typeof undoable === 'string' && Object.hasOwn(CHANGE_TEXT, undoable) ? CHANGE_TEXT[undoable] : 'a change'
  const pendingLabel = record(pending) && typeof pending.kind === 'string' && Object.hasOwn(PENDING_TEXT, pending.kind) && Number.isInteger(pending.index) && pending.index >= 0
    ? `A question is waiting for the person's yes or no: ${PENDING_TEXT[pending.kind]} step ${pending.index + 1}?` : null
  const facts = [
    Number.isInteger(lastStepIndex) && lastStepIndex >= 0 && lastStepIndex < steps.length ? `The last run in this conversation reached step ${lastStepIndex + 1}.` : null,
    undoable ? `A change made in this conversation can still be taken back: ${undoLabel}.` : null,
    pendingLabel,
  ].filter(Boolean)
  return `Procedure (${steps.length} steps):\n${lines.join('\n')}${facts.length ? `\n${facts.join('\n')}` : ''}\n\nMessage:\n${String(message).trim()}`
}

/**
 * askProcedureEdit({ message, procedure, lastStepIndex?, undoable?, pending?, client, thresholds?, timeoutMs?, signal? })
 *   -> { status: 'edit', kind, stepId, index } | { status: 'undo' } | { status: 'yes' } | { status: 'no' } | { status: 'none'|'uncertain'|'fallback' }
 * One request, two choice questions that are each answered by themselves (kind: what change; step: which step the message points at). Kind and step
 * are not merged into one question: a procedure holds up to 100 steps and one choice question holds at most 255 options. Unsure, unreadable or failed answers never change anything.
 */
export async function askProcedureEdit({ message, procedure, lastStepIndex = null, undoable = null, pending = null, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client) return { status: 'fallback', reason: 'not_configured' }
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text || text.length > 4000 || !record(procedure) || !Array.isArray(procedure.steps) || !procedure.steps.length || procedure.steps.length > 254 || !procedure.steps.every(s => record(s) && typeof s.id === 'string' && s.id && typeof s.op === 'string')) return { status: 'none', reason: 'invalid_input' }
  const thresholds = decisionThresholds(overrides)
  const kinds = [EDIT_REMOVE, EDIT_ASK, EDIT_STOP_ASKING, ...(undoable ? [EDIT_UNDO] : []), ...(pending ? [EDIT_YES, EDIT_NO] : []), EDIT_NONE]
  const questions = [
    choiceQuestion('procedure_edit_confirm', EDIT_QUESTION, kinds.map(value => ({ value, description: OPTION_TEXT[value] }))),
    choiceQuestion('procedure_edit_step', STEP_QUESTION, [...procedure.steps.map((step, i) => ({ value: stepValue(i + 1), description: stepOptionText(step, i, procedure.steps.length, lastStepIndex) })), { value: STEP_NONE, description: 'No single step can be told.' }]),
  ]
  let result
  try { result = await client.decide({ input: procedureTalkInput({ message: text, procedure, lastStepIndex, undoable, pending }), questions, timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: 'unreachable' } }
  const kind = readChoice(result?.answers, 'procedure_edit_confirm', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const step = readChoice(result?.answers, 'procedure_edit_step', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  // The receipt: closed values, confidences and states of both questions. Never the message.
  const receipt = { useCase: 'procedure.edit_confirm', usage: result?.usage, value: kind.value, confidence: kind.confidence, state: kind.state, step: step.value, stepConfidence: step.confidence, stepState: step.state }
  if (kind.state !== 'accepted') return { status: 'uncertain', receipt }
  if (kind.value === EDIT_UNDO && undoable) return { status: 'undo', receipt }
  if (kind.value === EDIT_YES && pending) return { status: 'yes', receipt }
  if (kind.value === EDIT_NO && pending) return { status: 'no', receipt }
  if (![EDIT_REMOVE, EDIT_ASK, EDIT_STOP_ASKING].includes(kind.value)) return { status: 'none', receipt }
  const index = step.state === 'accepted' ? procedure.steps.findIndex((_, i) => stepValue(i + 1) === step.value) : -1
  if (index < 0) return { status: step.state === 'accepted' ? 'none' : 'uncertain', receipt }
  return { status: 'edit', kind: kind.value, stepId: procedure.steps[index].id, index, receipt }
}

/**
 * planProcedureEdit(procedure, { kind, stepId }) -> { action: 'apply', change, args } | { action: 'ask', pendingKind, confirm } | { action: 'none' }
 * Facts only: a step that carries `confirm` is never removed and never loses its confirmation without the person being asked once.
 */
export function planProcedureEdit(procedure, { kind, stepId } = {}) {
  if (!Array.isArray(procedure?.steps)) return { action: 'none' }
  const step = procedure.steps.find(item => record(item) && item.id === stepId)
  if (!step) return { action: 'none' }
  if (kind === EDIT_REMOVE) {
    if (procedure.steps.length < 2) return { action: 'none' }
    return step.confirm ? { action: 'ask', pendingKind: 'remove', confirm: step.confirm } : { action: 'apply', change: 'removed', args: { removeSteps: [stepId] } }
  }
  if (kind === EDIT_ASK) return step.confirm || step.person === true ? { action: 'none' } : { action: 'apply', change: 'confirm_on', args: { setConfirm: { [stepId]: 'submit' } } }
  if (kind === EDIT_STOP_ASKING) return step.confirm ? { action: 'ask', pendingKind: 'confirm_off', confirm: step.confirm } : { action: 'none' }
  return { action: 'none' }
}

const receiptText = (change, name, revision, n) => change === 'removed' ? TALK_COPY.receiptRemoved(name, revision, n)
  : change === 'confirm_on' ? TALK_COPY.receiptConfirmOn(name, revision, n) : change === 'confirm_off' ? TALK_COPY.receiptConfirmOff(name, revision, n) : TALK_COPY.receiptUndone(name, revision)

/**
 * createProcedureTalk({ enabled, procedures, client, store?, thresholds?, log?, now? })
 *   procedures: () => the procedure service (list/get/update); store: () => chat store (recordProcedureTalk/listProcedureTalk) for receipts.
 *   note({ clientThreadId, procedureId, lastStepIndex? }): the tools tell which procedure this conversation ran, saved or edited (a fact).
 *   intent({ message, clientThreadId, turn: { conversationId, runId, answerId? } })
 *     -> { status: 'changed', receiptText, revision, procedureId } | { status: 'ask', text, yes, no, pendingId } | { status: 'none' }
 *   answer({ pendingId, answer: 'yes'|'no', turn }) -> the same shapes (the buttons of the question).
 *   receipts(conversationId) -> [{ runId, answerId, text }]
 *   judgments() -> the last 20 judgments, oldest first: [{ at, value, confidence, state, step, stepConfidence, stepState, status, result }]. Closed values,
 *     numbers and a time only: never the message, a procedure name or an id. Memory only (a bridge restart empties it). [] while the flag is off.
 * State kept in memory only (the conversation's procedure, the one change that can be undone, the waiting question): a bridge restart forgets
 * them, so after a restart nothing can be undone by talk and a waiting question is gone (nothing was changed by it).
 */
export function createProcedureTalk({ enabled = () => false, procedures, client, store = null, thresholds, log, now: rawNow = Date.now, newId = () => randomBytes(8).toString('hex') } = {}) {
  const now = () => {
    try {
      const t = typeof rawNow === 'function' ? Number(rawNow()) : Date.now()
      if (Number.isFinite(t)) return t
    } catch {}
    return Date.now()
  }
  const byThread = new Map() // clientThreadId -> { procedureId, lastStepIndex, undo: { procedureId, before, updatedAt, change, turns } | null, pending: { id, procedureId, kind, stepId, index, confirm, turns, clientThreadId, conversationId } | null }
  const seen = new Map()
  const inFlight = new Map()
  const keepSeen = (key, out) => { seen.set(key, out); if (seen.size > 200) seen.delete(seen.keys().next().value); return out }
  const judged = [] // the last PROCEDURE_TALK_JUDGMENTS judgments (see judgments())
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null), word = v => (typeof v === 'string' ? v : null)
  const svc = () => { try { return typeof procedures === 'function' ? procedures() : procedures } catch { return null } }
  const target = () => { try { return typeof store === 'function' ? store() : store } catch { return null } }
  const slot = id => { let s = byThread.get(id); if (!s) { s = { procedureId: null, lastStepIndex: null, undo: null, pending: null }; byThread.set(id, s); if (byThread.size > 200) byThread.delete(byThread.keys().next().value) } return s }
  const keep = (turn, text) => { try { target()?.recordProcedureTalk?.({ conversationId: turn.conversationId, runId: turn.runId, answerId: typeof turn.answerId === 'string' ? turn.answerId : null, text, ts: now() }) } catch { /* the line still shows live */ } }

  // The conversation's procedure: the one its tools last touched, else the newest one saved from this conversation.
  async function procedureOf(clientThreadId, state) {
    const service = svc(); if (!service) return null
    const noted = state.pending?.procedureId ?? state.procedureId
    if (noted) { const p = await service.get(noted); if (record(p)) return p }
    let newest = null
    const list = await service.list()
    if (!Array.isArray(list)) return null
    for (const row of list) {
      if (!record(row) || typeof row.id !== 'string') continue
      const p = await service.get(row.id)
      if (record(p) && p.source?.clientThreadId === clientThreadId && (!newest || p.updatedAt > newest.updatedAt)) newest = p
    }
    return newest
  }
  async function write(state, procedure, edited, change, index, turn) {
    const service = svc()
    if (!service) return { status: 'none' }
    const revision = revisionOf(procedure) + 1
    const saved = await service.update(procedure.id, { ...edited, revision }, { expectedUpdatedAt: procedure.updatedAt })
    if (saved?.ok !== true || !record(saved.procedure)) return { status: 'none' }
    state.procedureId = procedure.id
    state.undo = change === 'undone' ? null : { procedureId: procedure.id, before: procedure, updatedAt: saved.procedure.updatedAt, change, turns: PROCEDURE_TALK_TURNS + 1 }
    const text = receiptText(change, saved.procedure.name, revision, index + 1)
    keep(turn, text)
    return { status: 'changed', receiptText: text, revision, procedureId: procedure.id }
  }
  async function apply(state, procedure, plan, index, turn) {
    const edited = applyProcedureEdit(procedure, plan.args)
    return edited.error ? { status: 'none' } : write(state, procedure, edited.procedure, plan.change, index, turn)
  }
  // The person said yes to the waiting question: the step must still be the same one (same id, same place, still confirmed).
  async function applyPending(state, turn, expectedPendingId = null) {
    const pending = state.pending
    if (!pending || (expectedPendingId !== null && pending.id !== expectedPendingId)) return { status: 'none' }
    state.pending = null
    const procedure = await svc()?.get(pending.procedureId)
    const index = record(procedure) && Array.isArray(procedure.steps) ? procedure.steps.findIndex(step => record(step) && step.id === pending.stepId) : -1
    if (index < 0 || !procedure.steps[index].confirm || (pending.kind === 'remove' && procedure.steps.length < 2)) return { status: 'none' }
    return apply(state, procedure, pending.kind === 'remove' ? { change: 'removed', args: { removeSteps: [pending.stepId] } } : { change: 'confirm_off', args: { setConfirm: { [pending.stepId]: null } } }, index, turn)
  }
  const validTurn = turn => typeof turn?.conversationId === 'string' && turn.conversationId && typeof turn?.runId === 'string' && turn.runId

  return {
    receipts(conversationId) {
      if (!enabled()) return []
      try { const rows = target()?.listProcedureTalk?.(conversationId); return Array.isArray(rows) ? rows.map(r => ({ runId: r.runId, answerId: r.answerId ?? null, text: r.text })) : [] } catch { return [] }
    },
    judgments() { return enabled() ? judged.map(item => ({ ...item })) : [] },
    note({ clientThreadId, procedureId, lastStepIndex } = {}) {
      if (!enabled() || typeof clientThreadId !== 'string' || !clientThreadId || typeof procedureId !== 'string' || !procedureId) return
      const state = slot(clientThreadId)
      if (state.procedureId !== procedureId) state.lastStepIndex = null
      state.procedureId = procedureId
      if (Number.isInteger(lastStepIndex) && lastStepIndex >= 0) state.lastStepIndex = lastStepIndex
    },
    async intent(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const turn = body?.turn, clientThreadId = body?.clientThreadId
      if (!validTurn(turn) || typeof clientThreadId !== 'string' || !clientThreadId || typeof body?.message !== 'string') return { status: 'none', reason: 'invalid_input' }
      const key = `${turn.conversationId}/${turn.runId}`
      if (inFlight.has(key)) return inFlight.get(key)
      if (seen.has(key)) { const old = seen.get(key); return old.status === 'ask' && ![...byThread.values()].some(item => item.pending?.id === old.pendingId) ? { status: 'none' } : old }
      // A turn that already left a receipt (before a reload or a bridge restart) is never judged twice.
      const kept = (() => { try { return target()?.listProcedureTalk?.(turn.conversationId)?.find(row => row.runId === turn.runId) ?? null } catch { return null } })()
      if (kept) return { status: 'changed', receiptText: kept.text }
      const run = (async () => {
        const settle = out => keepSeen(key, out)
        const state = slot(clientThreadId)
        // One finished turn passes: the take-back and the waiting question live for 3 turns after the turn that made them.
        if (state.undo && (state.undo.turns -= 1) <= 0) state.undo = null
        if (state.pending && (state.pending.turns -= 1) <= 0) state.pending = null
        const procedure = await procedureOf(clientThreadId, state)
        if (!procedure) return settle({ status: 'none' }) // no procedure belongs to this conversation: nothing is asked of any model
        const current = state.undo && state.undo.procedureId === procedure.id && procedure.updatedAt === state.undo.updatedAt ? state.undo : (state.undo = null)
        const pending = state.pending && state.pending.procedureId === procedure.id ? state.pending : (state.pending = null)
        const asked = await askProcedureEdit({ message: body.message, procedure, lastStepIndex: state.lastStepIndex, undoable: current?.change ?? null, pending, client, thresholds: typeof thresholds === 'function' ? thresholds() : thresholds })
        let entry = null
        if (asked.receipt) {
          const r = asked.receipt
          entry = { at: now(), value: word(r.value), confidence: num(r.confidence), state: word(r.state), step: word(r.step), stepConfidence: num(r.stepConfidence), stepState: word(r.stepState), status: asked.status, result: null }
          judged.push(entry); if (judged.length > PROCEDURE_TALK_JUDGMENTS) judged.shift()
          if (typeof log === 'function') { try { log(r) } catch { /* log only */ } }
        }
        const done = out => { if (entry) entry.result = out?.status ?? null; return settle(out) }
        if (!enabled()) return done({ status: 'none', reason: 'off' })
        if (asked.status === 'undo') {
          if (!current || state.undo !== current) return done({ status: 'none' })
          const live = await svc()?.get(procedure.id)
          if (!record(live) || live.updatedAt !== current.updatedAt) { state.undo = null; return done({ status: 'none' }) }
          return done(await write(state, live, current.before, 'undone', 0, turn))
        }
        if (asked.status === 'yes') return done(pending ? await applyPending(state, turn, pending.id) : { status: 'none' })
        if (asked.status === 'no') { if (pending && state.pending?.id === pending.id) state.pending = null; return done({ status: 'none' }) }
        if (asked.status !== 'edit') return done({ status: 'none' })
        const plan = planProcedureEdit(procedure, asked)
        if (plan.action === 'apply') { state.pending = null; return done(await apply(state, procedure, plan, asked.index, turn)) }
        if (plan.action !== 'ask') return done({ status: 'none' })
        state.procedureId = procedure.id
        state.pending = { id: newId(), procedureId: procedure.id, kind: plan.pendingKind, stepId: asked.stepId, index: asked.index, confirm: plan.confirm, turns: PROCEDURE_TALK_TURNS + 1, clientThreadId, conversationId: turn.conversationId }
        return done({ status: 'ask', pendingId: state.pending.id, yes: TALK_COPY.askYes, no: TALK_COPY.askNo,
          text: plan.pendingKind === 'remove' ? TALK_COPY.askRemove(procedure.name, asked.index + 1, plan.confirm) : TALK_COPY.askConfirmOff(procedure.name, asked.index + 1, plan.confirm) })
      })()
      inFlight.set(key, run)
      try { return await run } finally { inFlight.delete(key) }
    },
    async answer(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      if (!validTurn(body?.turn) || typeof body?.pendingId !== 'string' || (body.answer !== 'yes' && body.answer !== 'no')) return { status: 'none', reason: 'invalid_input' }
      const state = [...byThread.values()].find(item => item.pending?.id === body.pendingId)
      if (!state) return { status: 'none' }
      if (state.pending.conversationId && state.pending.conversationId !== body.turn.conversationId) return { status: 'none' }
      if (typeof body.clientThreadId === 'string' && body.clientThreadId && state.pending.clientThreadId && state.pending.clientThreadId !== body.clientThreadId) return { status: 'none' }
      if (body.answer === 'no') { state.pending = null; return { status: 'none' } }
      const out = await applyPending(state, body.turn, body.pendingId)
      // the button's receipt replaces what the turn's repeat (a redraw) would answer
      keepSeen(`${body.turn.conversationId}/${body.turn.runId}`, out.status === 'changed' ? out : { status: 'none' })
      return out
    },
  }
}
