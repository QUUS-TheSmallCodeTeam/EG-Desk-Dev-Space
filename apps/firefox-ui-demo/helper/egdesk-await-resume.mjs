import { publicText } from './codex-chat-values.mjs'

/**
 * What an approved plan step is told when it starts, built only from public
 * gate facts: the gate kind and its exact target (origin + path, connected
 * folder + pattern, Terminal session, a label), which event opened it and when.
 * Raw event payloads, URL queries and any credential-looking text never enter.
 *
 * composeAwaitResume(...)  -> the contract's <egdesk-await-resume> message, sent
 *                             as the next turn of the conversation that proposed
 *                             the plan (resumeIn: 'sameThread').
 * composePlanStep(...)     -> the message for a step that runs in a new
 *                             conversation (resumeIn: 'newThread').
 * appendAnswers(message, answers) -> a graph task's own message plus 대표님's
 *                             answers, for graphs that are not plans.
 *
 * answers (CHAT-06 question gates, in gate order):
 *   { gateId, question, kind: 'choice', choice, label }   the option 대표님 picked
 *   { gateId, question, kind: 'text', text }              대표님's written answer (<= 500)
 * The step continues with these answers. Each is escaped (or CDATA for written
 * text) and credential-looking text is redacted, so it cannot break the block.
 */

const toText = value => (typeof value === 'string' ? value : (typeof value === 'number' || typeof value === 'boolean') ? String(value) : '')
const wellFormed = value => (typeof value === 'string' && !value.isWellFormed() ? value.toWellFormed() : value)
const stripControls = value => wellFormed(toText(value)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
const escapeXml = value => stripControls(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escapeAttr = value => escapeXml(value).replace(/[\r\n]/g, ' ').replace(/"/g, '&quot;')
// Long free text keeps its length: CDATA, with any "]]>" split across sections.
const cdata = value => `<![CDATA[${stripControls(value).replace(/]]>/g, ']]]]><![CDATA[>')}]]>`
const clean = (value, limit) => wellFormed(publicText(wellFormed(toText(value)), limit)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
const cleanInline = (value, limit) => clean(value, limit).replace(/[\r\n]+/g, ' ')

const BY = Object.freeze({
  'browser.oauthCompleted': 'login finished in the Browser',
  'file.changed': 'a matching file changed',
  'terminal.exit': 'the Terminal exited',
  'user.action': 'continued by hand',
})

function when(gate) {
  const ts = typeof gate?.satisfiedAt === 'string' && gate.satisfiedAt ? cleanInline(gate.satisfiedAt, 64) : ''
  return ts ? ` at ${ts}` : ''
}

/** One public sentence for a visible gate (task graph gates[] entry). */
export function describeGate(gate, { taskTitles = new Map() } = {}) {
  if (!gate || typeof gate !== 'object') return 'Condition met.'
  const byHand = gate.satisfiedBy === 'user.action'
  const expiredAt = typeof gate.expiredAt === 'string' && gate.expiredAt ? cleanInline(gate.expiredAt, 64) : ''
  const expired = expiredAt ? ` (its wait ran out at ${expiredAt})` : ''
  switch (gate.kind) {
    case 'task': {
      const taskId = cleanInline(gate.taskId, 128)
      const title = typeof taskTitles?.get === 'function' ? taskTitles.get(gate.taskId) : null
      return `Step ${title ? `"${clean(title, 200)}" ` : ''}(${taskId}) completed.`
    }
    case 'approval':
      return gate.status === 'satisfied' ? 'Approved.' : 'Approval is still pending.'
    case 'oauth': {
      const target = `${cleanInline(gate.origin, 256)}${cleanInline(gate.pathPrefix, 512)}`
      return byHand
        ? `Continued by hand instead of waiting for the login at ${target}${expired}${when(gate)}.`
        : `Login finished at ${target}${when(gate)}.`
    }
    case 'file': {
      const root = cleanInline(gate.root, 128)
      return byHand
        ? `Continued by hand instead of waiting for "${clean(gate.relativeGlob, 512)}" in connected folder ${root}${expired}${when(gate)}.`
        : `A file matching "${clean(gate.relativeGlob, 512)}" changed in connected folder ${root}${when(gate)}.`
    }
    case 'terminalExit': {
      const sessionId = cleanInline(gate.sessionId, 128)
      return byHand
        ? `Continued by hand instead of waiting for Terminal ${sessionId} to exit${expired}${when(gate)}.`
        : `Terminal ${sessionId} exited${Number.isSafeInteger(gate.exitCode) ? ` with code ${gate.exitCode}` : ''}${when(gate)}.`
    }
    case 'userAction':
      if (gate.answer) return `${gate.label ? `"${clean(gate.label, 200)}" was answered` : 'Answered'} by 대표님${expired}${when(gate)} (see answers).`
      return `${gate.label ? `"${clean(gate.label, 200)}" was confirmed` : 'Confirmed'}${byHand ? ' by hand' : ''}${expired}${when(gate)}.`
    default: {
      const by = typeof gate.satisfiedBy === 'string' && Object.hasOwn(BY, gate.satisfiedBy) ? BY[gate.satisfiedBy] : 'Condition met'
      return `${by}${when(gate)}.`
    }
  }
}

function summaryOf({ planTitle, gates, taskTitles }) {
  const met = (Array.isArray(gates) ? gates : []).filter(gate => gate && typeof gate === 'object' && gate.status === 'satisfied')
  if (!met.length) return `대표님 approved the plan "${clean(planTitle, 200)}"; this is its first step.`
  return met.map(gate => describeGate(gate, { taskTitles })).join(' ')
}

// Only well-formed answers, at most one per gate and eight in all.
function answerList(answers) {
  if (!Array.isArray(answers)) return []
  const seen = new Set()
  const out = []
  for (const answer of answers) {
    if (out.length >= 8) break
    if (!answer || typeof answer !== 'object' || typeof answer.gateId !== 'string' || !answer.gateId.trim() || seen.has(answer.gateId)) continue
    const valid = (answer.kind === 'choice' && typeof answer.choice === 'string' && answer.choice.length > 0)
      || (answer.kind === 'text' && typeof answer.text === 'string')
    if (!valid) continue
    seen.add(answer.gateId)
    out.push(answer)
  }
  return out
}
const answerValue = answer => answer.kind === 'choice' ? clean(answer.label || answer.choice, 200) : clean(answer.text, 500)
const questionOf = answer => typeof answer.question === 'string' && answer.question ? clean(answer.question, 200) : 'Question'

function answerLines(answers) {
  if (!answers.length) return []
  return [
    '  <answers>',
    ...answers.map(answer => answer.kind === 'choice'
      ? `    <answer gate="${escapeAttr(cleanInline(answer.gateId, 128))}" kind="choice" option="${escapeAttr(cleanInline(answer.choice, 128))}" question="${escapeAttr(questionOf(answer))}">${escapeXml(answerValue(answer))}</answer>`
      : `    <answer gate="${escapeAttr(cleanInline(answer.gateId, 128))}" kind="text" question="${escapeAttr(questionOf(answer))}">${cdata(answerValue(answer))}</answer>`),
    '  </answers>',
  ]
}

// Plain lines naming each answer, for a message that is not the XML block.
function answerSentences(answers) {
  return answers.map(answer => `- "${questionOf(answer)}": ${answer.kind === 'choice' ? `"${answerValue(answer)}" (option ${cleanInline(answer.choice, 128)})` : answerValue(answer)}`)
}

/**
 * composeAwaitResume({ graphId, planId, planTitle, task: { taskId, title }, instructions, gates, taskTitles, answers? })
 * gates: the step's visible gates (task graph gates[]); taskTitles: Map taskId -> title.
 */
export function composeAwaitResume({ graphId = '', planId = '', planTitle = '', task = {}, instructions = '', gates = [], taskTitles = new Map(), answers = [] } = {}) {
  const safeTask = task && typeof task === 'object' ? task : {}
  const taskId = cleanInline(safeTask.taskId, 128)
  const met = (Array.isArray(gates) ? gates : []).filter(gate => gate && typeof gate === 'object' && gate.status === 'satisfied')
  const given = answerList(answers)
  const lines = [
    '<egdesk-await-resume>',
    `  <await_id>${escapeXml(`${cleanInline(graphId, 128)}/${taskId}`)}</await_id>`,
    '  <status>satisfied</status>',
    `  <target>${escapeXml(`agent-task:${taskId}`)}</target>`,
    `  <summary>${escapeXml(summaryOf({ planTitle, gates: met, taskTitles }))}</summary>`,
    '  <evidence>',
    ...(met.length ? met.map(gate => `    <condition kind="${escapeAttr(cleanInline(gate.kind, 64))}" gate="${escapeAttr(cleanInline(gate.gateId, 128))}"${typeof gate.satisfiedBy === 'string' && gate.satisfiedBy ? ` by="${escapeAttr(cleanInline(gate.satisfiedBy, 64))}"` : ''}>${escapeXml(describeGate(gate, { taskTitles }))}</condition>`)
      : ['    <condition kind="approval">대표님 approved this plan.</condition>']),
    '  </evidence>',
    ...answerLines(given),
    `  <plan id="${escapeAttr(cleanInline(planId, 128))}">${escapeXml(clean(planTitle, 200))}</plan>`,
    `  <next_task id="${escapeAttr(taskId)}">`,
    `    <title>${escapeXml(clean(safeTask.title, 200))}</title>`,
    `    <instructions>${cdata(clean(instructions, 4000))}</instructions>`,
    '  </next_task>',
    '</egdesk-await-resume>',
    given.length
      ? 'Continue the approved plan with next_task above, following 대표님\'s answers above and using what this conversation already knows. Do not ask 대표님 to restate the task or the answers.'
      : 'Continue the approved plan with next_task above, using what this conversation already knows. Do not ask 대표님 to restate the task.',
  ]
  return lines.join('\n')
}

/** composePlanStep({ planTitle, task, instructions, gates, taskTitles, answers? }) for a step in a new conversation. */
export function composePlanStep({ planTitle = '', task = {}, instructions = '', gates = [], taskTitles = new Map(), answers = [] } = {}) {
  const safeTask = task && typeof task === 'object' ? task : {}
  const given = answerList(answers)
  return [
    `[EG-Desk approved plan "${clean(planTitle, 200)}" — step "${clean(safeTask.title, 200)}" (${cleanInline(safeTask.taskId, 128)})]`,
    `Conditions met: ${summaryOf({ planTitle, gates, taskTitles })}`,
    ...(given.length ? ['대표님\'s answers (follow them in this step):', ...answerSentences(given)] : []),
    '',
    clean(instructions, 4000),
  ].join('\n')
}

/** A graph task's own message with 대표님's answers after it; the message alone when there are none. */
export function appendAnswers(message, answers = []) {
  const given = answerList(answers)
  if (!given.length) return message
  return [toText(message), '', '[EG-Desk: 대표님 answered before this task started — follow these answers]', ...answerSentences(given)].join('\n')
}
