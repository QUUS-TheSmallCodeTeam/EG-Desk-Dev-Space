// c26: the command the person stopped. EG-Desk's own command tool (helper/egdesk-command-executor.mjs) stops the process when the run is interrupted; the engine's turn is already
// interrupted, so the tool result (stopped, how long, the signal, the output so far) never reaches it, and on the next turn the model cannot say what happened to the command
// (Main's check-7w: "whether it completed or was cut off cannot be confirmed"). The runtime keeps this one fact per conversation and gives it to the NEXT turn once, as EG-Desk
// context (the way the posted-answer note is), and to the draft check as known evidence, so a plain statement of it is supported. Facts only; no instruction to the model.
import { publicText, safeSlice } from './codex-chat-values.mjs'
import { redactStructuredSecrets } from './egdesk-terminal-judge.mjs'

export const STOPPED_COMMAND_KEY = 'egdesk_stopped_command'
export const STOPPED_COMMAND_LIMITS = Object.freeze({ commandChars: 300, outputChars: 800 })
const CMD_CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g
const OUT_CONTROL_OR_BIDI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g
const safeSuffix = (text, n) => {
  if (text.length <= n) return text
  let start = text.length - n
  if (start > 0 && start < text.length) {
    const hi = text.charCodeAt(start - 1), lo = text.charCodeAt(start)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) start++
  }
  return text.slice(start)
}
const clip = (v, n) => safeSlice(publicText(redactStructuredSecrets(String(v ?? '')).normalize('NFC').replace(/[\r\n]+/g, ' ').replace(CMD_CONTROL_OR_BIDI, '').replace(/`+/g, "'").trim(), Infinity), n)
const tailOf = (v, n) => {
  if (typeof v !== 'string' || !v) return ''
  const maxRaw = Math.max(n * 8, 16384)
  const rawTruncated = v.length > maxRaw
  const rawSlice = rawTruncated ? safeSuffix(v, maxRaw) : v
  const cleaned = redactStructuredSecrets(rawSlice).replace(/\r/g, '').replace(OUT_CONTROL_OR_BIDI, '').normalize('NFC').trimEnd()
  if (!cleaned) return ''
  const windowSize = Math.max(n * 4, 4096)
  const truncatedStart = rawTruncated || cleaned.length > windowSize
  const sample = cleaned.length > windowSize ? safeSuffix(cleaned, windowSize) : cleaned
  const masked = publicText(sample, Infinity)
  if (masked.length > n) return `…${safeSuffix(masked, n)}`
  return truncatedStart ? `…${masked}` : masked
}

/** The fact from the executor's record of a stopped command (null when it was not stopped or there is no command line). */
export function stoppedCommandFact(record) {
  if (!record || record.stopped !== true || typeof record.command !== 'string' || !record.command.trim()) return null
  const L = STOPPED_COMMAND_LIMITS
  const command = clip(record.command, L.commandChars)
  if (!command) return null
  return Object.freeze({
    command,
    durationMs: Number.isFinite(record.durationMs) && record.durationMs >= 0 ? Math.round(record.durationMs) : null,
    signal: typeof record.signal === 'string' && /^SIG[A-Z0-9]{1,12}$/.test(record.signal) ? record.signal : null,
    exitCode: Number.isSafeInteger(record.exitCode) ? record.exitCode : null,
    outputTail: tailOf(record.outputTail, L.outputChars),
  })
}

export const seconds = ms => {
  const n = Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 100) / 10 : 0
  return `${(n === 0 ? 0 : n).toFixed(1)} s`
}

/** The sentences, shared by the next turn's block and the draft check's evidence. */
function lines(fact, { output = true } = {}) {
  const hasDuration = Number.isFinite(fact?.durationMs) && fact.durationMs >= 0
  const out = [`The command \`${fact.command}\` was stopped at the person's request${hasDuration ? ` after ${seconds(fact.durationMs)}` : ''}.`,
    `EG-Desk ended its process${fact.signal ? ` with signal ${fact.signal}` : ''}: the command did not run to its end${fact.exitCode === null ? ' and has no exit code' : ''}, and its process has exited.`]
  if (output) out.push(fact.outputTail ? `Output printed before it was stopped (last part):\n${fact.outputTail}` : 'It had printed no output before it was stopped.')
  return out
}

/** What the next turn gets (EG-Desk context for the engine only; never shown in the chat). */
export const stoppedCommandBlock = fact => ['EG-Desk fact about the last command you started in this conversation:', ...lines(fact)].join('\n')

/** What the draft check may know about the answer's statement of it; the output only where the run's models may receive terminal data. */
export const stoppedCommandEvidence = (fact, { outputAllowed = false } = {}) => ({ id: 'stopped', kind: 'terminal', time: 'past', source: 'run', text: lines(fact, { output: outputAllowed }).join('\n') })
