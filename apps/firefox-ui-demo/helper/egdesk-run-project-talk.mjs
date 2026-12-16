import { randomUUID } from 'node:crypto'
import { publicText } from './codex-chat-values.mjs'
import { RUN_PROJECT_TALK_TEXT } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'
import { choiceQuestion, decisionThresholds, readChoice } from './egdesk-decision-questions.mjs'

// The person does not configure the run project; they say it (flag EGDESK_RUN_PROJECT_BY_TALK, default off).
// Right before a message is sent, the decision model answers one question (run_project_pick): does the message ask to run THIS request in one of
// the listed other projects (at most 8), or not? Sure enough: the screen sets that project as this request's run project (the same per-request
// target the project panel sets, verified the same way) and one quiet receipt line stays under the answer. The run folder is a permission scope:
// it only ever changes on the person's own words, never by a guess. Unsure, unreadable or failed answers change nothing. No word list decides.

// Every new person-facing sentence of this flow lives in one place, the screen module (the origin line is drawn there without a bridge call).
export { RUN_PROJECT_TALK_TEXT }

export const RUN_PROJECT_NONE = 'none'
export const RUN_PROJECT_MAX_CANDIDATES = 8
export const RUN_PROJECT_QUESTION = 'Does the Message explicitly ask to RUN or DO THIS request in one of the listed Other Projects instead of the Current Project (changing the execution project or working folder where the work runs)? Answer with that project (project_N) only when the person clearly asks to switch the execution location or working folder to that listed project (such as running or starting a task, command, app, or server for that project). The "(Board: ...)" part of a candidate label is only identifying context for which project folder it belongs to; mentioning a Board name alone does not mean a request to change the execution project. Answer none when the Message does not ask to change where the work runs, including Board or card UI actions such as putting, moving, or removing a card in a Board, opening or switching a Board, connecting or disconnecting a conversation to a Board, or undoing card layout, showing a card, or saving a memo, as well as when it only mentions a project or Board as a topic, asks about the projects, uses negations asking not to use a listed project or to stay in the Current Project, gives a quoted example or wording question, asks to run in multiple listed projects at once, or does not make clear which single listed project is meant. Requests to explain, ask questions about, compare, or describe how a project builds, works, or is structured are not execution-project switches and must always answer none unless the person explicitly asks to run or execute a task, command, app, or server in that project.'
const NAME = value => typeof value === 'string' && !!value.trim() && value.length <= 120 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(value) && value.isWellFormed()
const ID = /^[A-Za-z0-9._:-]{1,128}$/
const turnIdOk = value => typeof value === 'string' && !!value.trim() && value.length <= 512 && !value.includes('\0')
const optionValue = index => `project_${index + 1}`

/** One candidate's line for the model: names only (the Board's title and the project folder's display name). Never a path, never an id. */
const candidateLabel = c => (c.project && c.project !== c.board ? `${c.project} (Board: ${c.board})` : c.board)
const normalizedCandidateLabel = c => candidateLabel(c).replace(/\s+/g, ' ').normalize('NFKC').toLowerCase()

/** The question's input: the person's message, the current project's name and the candidates' names. */
export function runProjectInput({ message, current, candidates } = {}) {
  const list = Array.isArray(candidates) ? candidates : []
  const msg = typeof message === 'string' ? publicText(message.trim(), Infinity) : ''
  const cur = typeof current === 'string' && current ? publicText(current, Infinity) : '(none)'
  return `Current Project: ${cur}\nOther Projects:\n${list.map((c, i) => `- ${optionValue(i)}: ${publicText(candidateLabel(c), Infinity)}`).join('\n')}\n\nMessage:\n${msg}`
}

function checkedCandidates(candidates) {
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > RUN_PROJECT_MAX_CANDIDATES) return null
  const out = []
  for (const c of candidates) {
    if (!c || !NAME(c.board) || (c.project != null && !NAME(c.project))) return null
    out.push({ board: c.board.trim(), project: c.project == null ? null : c.project.trim() })
  }
  return out
}

/**
 * askRunProjectPick({ message, current, candidates: [{ board, project? }] (1 to 8), client, thresholds?, timeoutMs?, signal? })
 *  → { status: 'pick'|'none'|'uncertain'|'fallback', index?, name?, receiptText?, receipt? }
 * One choice question (run_project_pick): the candidates plus none. Only an accepted candidate is a pick.
 */
export async function askRunProjectPick({ message, current, candidates, client, thresholds: overrides, timeoutMs, signal } = {}) {
  if (!client || typeof client.decide !== 'function') return { status: 'fallback', reason: 'not_configured' }
  if (signal?.aborted) return { status: 'fallback', reason: 'aborted' }
  const text = typeof message === 'string' ? message.trim() : ''
  const list = checkedCandidates(candidates)
  if (!text || text.length > 4000 || !list || (current != null && !NAME(current))) return { status: 'none', reason: 'invalid_input' }
  const thresholds = decisionThresholds(overrides)
  const options = [...list.map((c, i) => ({ value: optionValue(i), description: `The Message explicitly asks to run or do this request in the execution project / working folder ${candidateLabel(c)} instead of the Current Project (not a Board or card UI action).` })),
    { value: RUN_PROJECT_NONE, description: 'The Message does not ask to change the execution project or working folder (including Board or card UI actions such as putting, moving, or removing a card in a Board, opening or switching a Board, connecting or disconnecting a conversation to a Board, undoing card layout, showing a card, or saving a memo, merely mentioning a Board or project, negations asking not to use a listed project or to stay in the Current Project, quoted examples, or requests asking to run in multiple listed projects at once), or it is not clear which single listed project is meant. Choose none whenever the Message asks to explain, answer questions about, compare, or describe how a project builds, works, or is structured without explicitly asking to run or execute a task, command, app, or server in that project.' }]
  let result
  try { result = await client.decide({ input: runProjectInput({ message: text, current: current?.trim() || null, candidates: list }), questions: [choiceQuestion('run_project_pick', RUN_PROJECT_QUESTION, options)], timeoutMs, signal }) }
  catch { return { status: 'fallback', reason: signal?.aborted ? 'aborted' : 'unreachable' } }
  const read = readChoice(result?.answers, 'run_project_pick', { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const receipt = { useCase: 'chat.run_project_pick', usage: result?.usage, value: read.value, confidence: read.confidence, state: read.state }
  if (read.state !== 'accepted') return { status: 'uncertain', receipt }
  const index = list.findIndex((_, i) => optionValue(i) === read.value)
  if (index < 0) return { status: 'none', receipt }
  const pickedLabel = normalizedCandidateLabel(list[index])
  if (list.filter(c => normalizedCandidateLabel(c) === pickedLabel).length > 1) {
    return { status: 'none', reason: 'ambiguous_candidate', receipt }
  }
  const name = list[index].project || list[index].board
  return { status: 'pick', index, name, receiptText: RUN_PROJECT_TALK_TEXT.receipt(name), receipt }
}

/** The persisted receipts of one conversation: [{ runId, answerId, text }] (empty without a store). */
export function listRunProjectReceipts({ store, conversationId } = {}) {
  try {
    const s = typeof store === 'function' ? store() : store
    const rows = s?.listRunProjectTalk?.(conversationId)
    return Array.isArray(rows) ? rows.filter(r => r && typeof r === 'object').map(r => ({ runId: r.runId, answerId: r.answerId ?? null, text: r.text })) : []
  } catch { return [] }
}

/**
 * The bridge side. pick(body) is asked before the send (no turn exists yet) and answers { status: 'pick', index, pickId, receiptText } or { status: 'none' }.
 * record({ pickId, turn }) keeps the receipt of that same pick under the turn it was sent with: a receipt can only come from a real accepted pick, once.
 */
export function createRunProjectTalk({ enabled = () => false, client, thresholds, log, store = null, now = Date.now, timeoutMs = 4000 } = {}) {
  const picks = new Map()
  const target = () => { try { return typeof store === 'function' ? store() : store } catch { return null } }
  const safeNow = () => {
    const t = typeof now === 'function' ? Number(now()) : Date.now()
    return Number.isFinite(t) ? t : Date.now()
  }
  return {
    receipts: conversationId => (enabled() ? listRunProjectReceipts({ store: target, conversationId }) : []),
    async pick(body, { signal } = {}) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      let resolvedThresholds = thresholds
      if (typeof thresholds === 'function') {
        try { resolvedThresholds = thresholds() } catch { return { status: 'none' } }
      }
      const result = await askRunProjectPick({ message: body?.message, current: body?.current ?? null, candidates: body?.candidates, client, thresholds: resolvedThresholds, timeoutMs, signal })
      const { receipt, ...pub } = result
      if (receipt && typeof log === 'function') { try { log(receipt) } catch { /* log only */ } }
      if (pub.status !== 'pick') return { status: 'none' }
      const pickId = randomUUID()
      picks.set(pickId, { text: pub.receiptText }); if (picks.size > 200) picks.delete(picks.keys().next().value)
      return { status: 'pick', index: pub.index, pickId, receiptText: pub.receiptText }
    },
    record(body) {
      if (!enabled()) return { status: 'none', reason: 'off' }
      const turn = body?.turn
      const pick = typeof body?.pickId === 'string' ? picks.get(body.pickId) : null
      if (!pick || !turnIdOk(turn?.conversationId) || typeof turn?.runId !== 'string' || !ID.test(turn.runId)) return { status: 'none', reason: 'invalid_input' }
      const answerId = turnIdOk(turn.answerId) ? turn.answerId : null
      try {
        const kept = target()?.recordRunProjectTalk?.({ conversationId: turn.conversationId, runId: turn.runId, answerId, text: pick.text, ts: safeNow() })
        if (!kept) return { status: 'none', reason: 'not_stored' }
        picks.delete(body.pickId)
        return { status: 'recorded', text: kept.text }
      } catch { return { status: 'none', reason: 'not_stored' } }
    },
  }
}
