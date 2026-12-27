// c32 (owner direction U13, "끼릭끼릭 탁탁"; audit l6-c29-u13-audit.md R-A, corrected by the owner: the approval STATE is the action layer, the words are the conversation layer):
// approvals decision-first, behind EGDESK_DECISION_FIRST_APPROVALS=on (needs EGDESK_DECISION_FIRST=on; default off).
//
// Today: the gate denies a command that needs the person (needs_person), the ENGINE words the question, the person answers, and only then does a new engine turn start in which the
// engine calls the tool again (8.1 s measured) to run it; a decline stalled to a 180 s timeout twice in real runs. With the flag, the question stays the engine's (conversation layer:
// nothing is posted by code, no new copy). What changes is the reply: the Decision settles which pending approval it refers to and whether it approves or declines (the existing approval
// judgement, reply_runs_command / reply_declines_command, against the one command the ledger waits on), and CODE acts at once: it runs the approved command once through the executor, or
// cancels the declined one. Then the engine continues ONCE, with what became of the command as context (no tool call needed), and words the answer.
// Expected (audit): the command runs 0.9 s after the reply instead of 8.1 s, a decline is settled in 0.4 s instead of waiting on the engine.
import { maskSecrets } from './egdesk-secret-mask.mjs'
import { endedPartwayNote } from './egdesk-command-executor.mjs'

export const APPROVALS_FAST_LIMITS = Object.freeze({ commandChars: 300, tailChars: 600, timeoutMs: 2500 })
export const APPROVAL_RESULT_KEY = 'egdesk_approval_outcome'

function safeText(value) {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

function cleanCommand(raw) {
  const masked = maskSecrets(safeText(raw)).toWellFormed()
  return masked.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, APPROVALS_FAST_LIMITS.commandChars).toWellFormed()
}

function cleanTail(raw) {
  const text = safeText(raw)
  if (!text) return ''
  const masked = maskSecrets(text).toWellFormed()
  return masked.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(-APPROVALS_FAST_LIMITS.tailChars).toWellFormed()
}

/** How the approved command ended, from what the runner answered: the words the Agent hears must not say more than the screen does. */
export function approvalOutcomeOf({ status, stopped = false, exitCode = null } = {}) {
  if (status === 'stopped') return stopped ? 'stopped' : 'unused'
  if (status !== 'ran') return 'unused'
  return stopped ? 'timed_out' : Number.isSafeInteger(exitCode) ? 'ran' : 'unknown'
}

/** What the engine's continuing turn is told (EG-Desk context, facts only; never shown in the chat). */
export function approvalOutcomeBlock(options = {}) {
  const { outcome, command, exitCode = null, durationMs = null, tail = '', note = '' } = options && typeof options === 'object' ? options : {}
  const head = 'EG-Desk fact about the command the person was asked to approve in this conversation:'
  const c = `\`${cleanCommand(command)}\``
  if (outcome === 'declined') return `${head}\nThe person declined ${c}. EG-Desk did not run it, and it is not pending any more. Do not call the tool for it.`
  if (outcome === 'unused') return `${head}\nThe person approved ${c}, but EG-Desk did not run it${typeof note === 'string' && note ? `. ${note} Set that right before you call the tool again: the same call would only ask the person again.` : ': nothing was begun.'}` // note: why it could not be started, in the runner's words
  if (['ran', 'timed_out', 'stopped', 'unknown'].includes(outcome)) {
    const durationPart = typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? ` (${(Math.round(durationMs / 100) / 10).toFixed(1)} s)`
      : ''
    const exitPart = Number.isSafeInteger(exitCode) ? ` with exit code ${exitCode}` : ' (no exit code)'
    const cleanOut = cleanTail(tail)
    const half = 'it did not finish, and what it changes may be half done.'
    const came = outcome === 'timed_out' ? `EG-Desk began it, and it ran past its time limit and was ended partway${durationPart}: ${half} Check what it did before you run it again.`
      : outcome === 'stopped' ? `EG-Desk began it, and the person stopped it partway${durationPart}: ${half} Do not run it again unless the person asks for it.`
      : outcome === 'unknown' ? 'EG-Desk tried to run it and got no exit code: it may never have started, or may have ended partway. Check what it did before you run it again.'
      : `EG-Desk ran it once${durationPart}${exitPart}. ${endedPartwayNote(exitCode) || 'Do not call the tool for it again.'}`
    return `${head}\nThe person approved ${c}; ${came}${cleanOut ? `\nLast lines of its output:\n${cleanOut}` : ''}`
  }
  return `${head}\nThe person's reply did not approve ${c}; EG-Desk did not run it.`
}
