import { createHash } from 'node:crypto'
import { commandText, factText, wholeCommand, wholeText } from './codex-approval-facts.mjs'
import { previewDiff } from './egdesk-file-tools.mjs'
import { redactStructuredSecrets } from './egdesk-terminal-judge.mjs'

// What EG-Desk's own tools stopped before doing, as the screen shows it under the Agent's question. The Agent asks in its own words; this is the exact thing the
// ledger (egdesk-gate-hook-broker.mjs) will let through, so the person never says yes to a summary. Nothing here can approve anything: the ledger alone does.
export const HELD_ASK_EVENT = 'heldAsk.changed'
export const HELD_ASK_TEXT_CHARS = 20_000
// 'waiting' until the person's next message is read; then 'approved' (that one thing, in that one next turn) or 'declined', and 'closed' when the ledger no longer waits for any other reason.
// What was approved ends as 'done', 'stopped' (begun, and cut off by a stop, its time limit or a signal), 'unused' (the turn it was for ended, or never began, without it) or 'unknown' (let through, and nothing told what came of it).
export const HELD_ASK_OUTCOMES = Object.freeze(['done', 'stopped', 'unused', 'unknown'])
export const HELD_ASK_STATES = Object.freeze(['waiting', 'approved', 'declined', 'closed', ...HELD_ASK_OUTCOMES])
export const HELD_ANSWER_DECISIONS = Object.freeze(['accept', 'decline'])

/** One question of one turn: the same thing asked again in a later turn is another question. */
export const heldAskId = (turnId, key) => `held-${createHash('sha256').update(`${turnId}\0${key}`).digest('hex').slice(0, 32)}`

const CWD_CHARS = 2000
// How a part is said: what is kept and sent to every screen has its secrets masked; the very words are for the person who is asked, on request only.
// A name (file, folder, page control) is one line: what could make it read as another one is written out, as in a request for permission.
const KEPT = { name: text => factText(redactStructuredSecrets(text)), block: text => commandText(redactStructuredSecrets(text)), cwd: factText }
const VERY = { name: wholeText, block: wholeCommand, cwd: wholeText }
// The changes of a file whose lines end the way of Windows: that end is of every line, so it is not written out at each. Where the file goes from one way to the
// other, one line says so; where both ways are mixed, each is written out as it is. The last line of a file has no end and tells nothing.
function changedLines(diff) {
  if (!diff.includes('\r')) return diff
  const lines = diff.split('\n'), head = lines.splice(0, /^--- .*\n\+\+\+ .*\n@@/.test(diff) ? 3 : 0)
  const sides = ['-', '+'].map(mark => lines.filter(line => line[0] === ' ' || line[0] === mark)), ended = line => line.endsWith('\r')
  if (sides.some(side => side.length && side.at(-1)[0] !== ' ' && ended(side.at(-1)))) return diff // a return that no new line follows ends no line
  const [[was, ...otherWas], [is, ...otherIs]] = sides.map(side => [...new Set(side.map(ended).filter((end, i) => end || i < side.length - 1))])
  if (otherWas.length || otherIs.length) return diff
  const windows = 'Windows 방식(CRLF)', mac = 'Mac 방식(LF)'
  const said = is && !was ? [`줄바꿈이 ${was === false ? `${mac}에서 ` : ''}${windows}으로 바뀝니다`] : is === false && was ? [`줄바꿈이 ${windows}에서 ${mac}으로 바뀝니다`] : []
  const plain = lines.map(line => line.replace(/\r$/, ''))
  // Every line is another one then, and what the Agent wants to change would stand somewhere among them all: with that end told, only the lines whose words change are.
  if (said.length && head.length && plain.every(line => ' -+'.includes(line[0]))) {
    const [before, after] = ['-', '+'].map(mark => plain.filter(line => line[0] === ' ' || line[0] === mark).map(line => line.slice(1))).map(side => side.length ? side.join('\n') : null)
    if (before === after) return [...said, '글자는 바뀌지 않습니다'].join('\n')
    return [...said, ...head.slice(0, 2), ...previewDiff('', before, after, Infinity).diff.split('\n').slice(2)].join('\n')
  }
  return [...said, ...head, ...plain].join('\n')
}

/** The ledger's entry → { kind, parts: { text, detail?, place?, cwd? }, told }. told: everything a yes would let through is among the parts. */
function askedParts({ command, cwd, own = null, shown = null }, say) {
  if (shown && (shown.kind === 'delete' || shown.kind === 'overwrite')) {
    const diff = shown.kind === 'overwrite' && typeof shown.diff === 'string' ? shown.diff : ''
    return { kind: shown.kind, told: shown.kind === 'delete' || Boolean(diff) && shown.truncated !== true, parts: { text: say.name(shown.path), ...(diff ? { detail: say.block(changedLines(diff)) } : {}), cwd: say.cwd(cwd) } }
  }
  const press = own === 'page' ? /^press "([\s\S]*)" on (.+)$/.exec(command) : null
  if (press) return { kind: 'press', told: true, parts: { text: say.name(press[1]), place: say.name(press[2]) } }
  return { kind: 'command', told: true, parts: { text: say.block(command), ...(own === 'page' ? {} : { cwd: say.cwd(cwd) }) } }
}
const limitOf = part => part === 'cwd' ? CWD_CHARS : HELD_ASK_TEXT_CHARS
const fits = parts => Object.entries(parts).every(([part, text]) => text.length <= limitOf(part))
/** The parts of a question that masking changed, as they are; null when none was. A Korean name may be kept in parts (as a Mac does) or composed: that is the same name, and nothing masked. */
function maskedParts(ask) {
  const kept = askedParts(ask, KEPT).parts, changed = Object.entries(askedParts(ask, VERY).parts).filter(([part, text]) => text.normalize('NFC') !== kept[part].normalize('NFC'))
  return changed.length ? Object.fromEntries(changed) : null
}
/** Whether everything a yes would let through can stand on the screen. What cannot is allowed by nothing said or pressed here. */
export const heldAskWhole = ask => { const { parts, told } = askedParts(ask, VERY); return told && fits(parts) }
/** Whether something of it is masked: then a yes counts only after its very words were handed to the person (readAsk of the ledger). */
export const heldAskMasked = ask => maskedParts(ask) !== null
/** The very words of the masked parts, for the person who is asked. null: nothing is masked, or it is too long to be shown whole (it cannot be allowed here). */
export const heldAskVeryWords = ask => fits(askedParts(ask, VERY).parts) ? maskedParts(ask) : null

/** The ledger's entry → the fact on the run that asked: { askId, kind, text, detail?, place?, cwd?, whole, masked?, state }. */
export function heldAskFact(ask = {}, state = 'waiting') {
  const { kind, parts } = askedParts(ask, KEPT)
  return { askId: ask.id, state: HELD_ASK_STATES.includes(state) ? state : 'closed', kind, ...Object.fromEntries(Object.entries(parts).map(([part, text]) => [part, text.slice(0, limitOf(part)).toWellFormed()])),
    whole: heldAskWhole(ask), ...(heldAskMasked(ask) ? { masked: true } : {}), ...(ask.byButton ? { byButton: true } : {}) } // what cannot be shown whole cannot be allowed here
}

/** Whether this question stood on the screen, under the Agent's words, when the person wrote: the screen names what it showed. */
export const heldAskWasShown = (body, askId) => typeof askId === 'string' && Array.isArray(body?.heldAsksShown) && body.heldAsksShown.length <= 16 && body.heldAsksShown.includes(askId)

/** A press on the shown question, as the send carries it. null: none; undefined: not readable. */
export function heldAnswerOf(body) {
  if (body?.heldAnswer === undefined) return null
  const answer = body.heldAnswer
  return typeof answer?.askId === 'string' && /^held-[0-9a-f]{32}$/.test(answer.askId) && HELD_ANSWER_DECISIONS.includes(answer.decision)
    ? { askId: answer.askId, decision: answer.decision } : undefined
}
