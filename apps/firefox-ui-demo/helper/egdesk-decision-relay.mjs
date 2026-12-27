// POST /v1/decision/select: another program on this computer (the EG-Desk dev-wiki plugin inside T3 Code, Claude Code or Codex) may ask EG-Desk's own
// Decision client which wiki pages a message needs and what kind of message it is. The API key stays in EG-Desk: it is read by the client for the one
// request it is used in, and no reply, header, error or log of this route carries it.
//
// Off unless EGDESK_DECISION_RELAY=on (default off). Off: the bridge has no handler and the path answers 404 like any unknown path.
// On, a request still needs the person's own choice (decisionContext mode 'on'), a saved Gemini key and room in the shared monthly budget.
//
// This is not a general model proxy. The questions are the fixed sentences below; a caller sends only the material (page titles, the message) and gets
// back probabilities. There is no field for a question, a model, an endpoint or a header.
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { DECISION_ERROR_CODES, estimateInputTokens } from './egdesk-decision-client.mjs'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { maskSecrets, secretsIn } from './egdesk-secret-mask.mjs'

export const DECISION_RELAY_FLAG = 'EGDESK_DECISION_RELAY'
export const decisionRelayEnabled = (env = process.env) => env?.[DECISION_RELAY_FLAG] === 'on'
export const DECISION_RELAY_PATH = '/v1/decision/select'
export const DECISION_RELAY_LIMITS = Object.freeze({ bodyBytes: 1024 * 1024, inputTokens: 262_144, timeoutMs: 7000, pages: 2000, bodyPages: 16, pageText: 1600, group: 254, message: 20_000, previous: 2000, earlier: 6, earlierText: 600, replies: 12, replyText: 600, pieces: 40, maxInFlight: 6, maxPerMinute: 60 })

// The sentences the thresholds were measured with. Changing a word moves the probabilities, so they are kept letter for letter.
const PICK = 'Which wiki page (listed by key in pages) does the assistant most need to read to answer latestMessage correctly or to do the work it asks for?'
const PICK_NONE = 'No page is needed: latestMessage can be handled without any of these.'
const FIX = 'If you say no, this message is lost and the user has to say it again. In latestMessage below, is the user correcting, criticizing or frustrated with the assistant, suggesting another way, or setting or telling something that still matters after this task? A question counts when it implies any of these. A plain question, a one-time order and an approval do not.'
const MISS_2 = 'Does previousAnswer admit that the assistant had missed, forgotten, not checked, or gotten wrong something it should have known or done?'
const MISS_3 = 'previousAnswer에서, 챙기는 사람이 없어 빠지거나 밀려 쌓여 있던 일이 지금에야 드러나는가'
const REACTION_KINDS = Object.freeze({
  praise: 'The user is satisfied with what the assistant did or said.',
  correction: 'The user says that something the assistant did or said is wrong, missing or not what they meant, and names or implies what is right.',
  complaint: 'The user is annoyed or unhappy with how the assistant works.',
  urging: 'The user asks the assistant to hurry, to stop asking or waiting, or to get on with it.',
  change: 'The user changes or adds an instruction about how the assistant should work or answer from now on.',
  unclear: 'The user could not tell something from what the assistant wrote or did, so asks back: what a word means, who or where or which one, whether it is done, why it was done that way, or checks whether their own reading is right.',
  approval: 'A yes, a go-ahead or an answer to what the assistant asked or proposed.',
  ambiguous: 'A short reply whose reaction cannot be read.',
  none: 'A new request, a new question or new information that does not react to what the assistant did or said.',
})
const REACTION_STRENGTHS = Object.freeze({
  mild: 'A passing remark or a calm question. No annoyance.',
  clear: 'A plain statement that something is wrong or should be different.',
  strong: 'Emphatic: openly annoyed, sarcastic, insistent, or saying again what was already said.',
  none: 'It does not react to the assistant.',
})
const BLAME = 'Did the user have to write this because the assistant\'s answer or work was wrong, unclear, incomplete, late, or different from what the user had already said?'
const reading = no => `Read only 말 ${no} (the user's newest message, "fresh"). previousAnswer is what the user had just read on the screen. quote and pasted parts are not the user's own words.\n`

const FIELDS = Object.freeze({
  catalog: ['pages', 'earlierMessages', 'previousAnswer', 'replyingTo', 'latestMessage'],
  body: ['pages', 'earlierMessages', 'previousAnswer', 'replyingTo', 'latestMessage', 'replies'],
  delegate: ['pages', 'work'],
  turn: ['turnNo', 'pieces', 'previousAnswer', 'replyingTo', 'latestMessage'],
})
const PAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const PIECE_KINDS = ['own', 'quote', 'pasted']
const HOME = /(?<![A-Za-z0-9])\/(?:Users|home)\/[^/\s"'`<>:]+/g

const failure = (code, status) => Object.assign(new Error(code), { relay: { code, status } })
const invalid = () => failure('invalid_request', 400)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// scheme://user:password@host. The shared mask files it under [url] together with every link that has a query, so it is looked for on its own.
const LOGIN_URL = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@/i
const hasSecret = text => LOGIN_URL.test(text) || secretsIn(text).some(kind => kind === '[key]' || kind === '[token]')
const masked = (text, max) => maskSecrets(text).replace(HOME, '~').slice(0, max).toWellFormed()

function readList(value, max, read) {
  if (!Array.isArray(value) || value.length > max) throw invalid()
  return value.map(read)
}
function readText(value, max, { required = false } = {}) {
  if (value === undefined && !required) return ''
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max * 4) throw invalid()
  return value
}
/** The person's newest words: with a key, a token or a password in them nothing is sent. */
function own(value, max, options) {
  const text = readText(value, max, options)
  if (hasSecret(text)) throw failure('secret_blocked', 422)
  return masked(text, max)
}
/** Older lines only help the reading: one with a secret in it is left out. */
const older = (value, max) => { const text = readText(value, max); return hasSecret(text) ? '' : masked(text, max) }

function readBody(body, limits) {
  if (body.v !== 1 || !Object.hasOwn(FIELDS, body.stage)) throw invalid()
  const { stage } = body
  if (Object.keys(body).some(key => !['v', 'stage', 'timeoutMs', ...FIELDS[stage]].includes(key))) throw invalid()
  const timeoutMs = body.timeoutMs ?? limits.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limits.timeoutMs) throw invalid()
  const out = { stage, timeoutMs }
  if (stage !== 'turn') {
    const seen = new Set()
    out.pages = readList(body.pages, stage === 'body' ? limits.bodyPages : limits.pages, page => {
      if (!isObject(page) || Object.keys(page).sort().join() !== 'id,text' || typeof page.id !== 'string' || !PAGE_ID.test(page.id) || seen.has(page.id)) throw invalid()
      seen.add(page.id)
      return { id: page.id, text: masked(readText(page.text, limits.pageText, { required: true }), limits.pageText) }
    })
    if (!out.pages.length) throw invalid()
  }
  if (stage === 'delegate') return { ...out, work: own(body.work, limits.message, { required: true }) }
  out.latestMessage = own(body.latestMessage, limits.message, { required: true })
  out.previousAnswer = older(body.previousAnswer, limits.previous)
  out.replyingTo = older(body.replyingTo, limits.previous)
  if (stage === 'turn') {
    const turnNo = body.turnNo ?? 1
    if (!Number.isInteger(turnNo) || turnNo < 1 || turnNo > 1_000_000) throw invalid()
    out.turnNo = turnNo
    out.pieces = readList(body.pieces, limits.pieces, piece => {
      if (!isObject(piece) || Object.keys(piece).sort().join() !== 'kind,text' || !PIECE_KINDS.includes(piece.kind)) throw invalid()
      return { kind: piece.kind, text: own(piece.text, limits.previous, { required: true }) }
    })
    if (!out.pieces.some(piece => piece.kind === 'own')) throw invalid()
    return out
  }
  out.earlierMessages = body.earlierMessages === undefined ? [] : readList(body.earlierMessages, limits.earlier, text => older(text, limits.earlierText)).filter(Boolean)
  if (body.replies !== undefined) {
    out.replies = readList(body.replies, limits.replies, item => {
      if (!isObject(item) || Object.keys(item).sort().join() !== 'quote,reply') throw invalid()
      return { reply: own(item.reply, limits.replyText, { required: true }), quote: own(item.quote, limits.replyText) }
    })
    if (out.replies.length < 2) throw invalid()
  }
  return out
}

const choice = (name, instructions, table) => ({ type: 'choice', name, instructions, choices: Object.entries(table).map(([value, description]) => ({ value, ...(description ? { description } : {}) })) })
const yesNo = (name, instructions) => choice(name, instructions, { yes: '해당', no: '해당 없음' })
const filled = value => Object.fromEntries(Object.entries(value).filter(([, item]) => (Array.isArray(item) ? item.length : item)))

/** The fixed questions for one stage, and how to read the answers back into plain numbers. */
function questionsFor(ask, limits) {
  if (ask.stage === 'turn') {
    const { turnNo, pieces, latestMessage, replyingTo } = ask
    const previousAnswer = ask.previousAnswer?.trim() ? ask.previousAnswer : undefined
    const mixed = pieces.some(piece => piece.kind !== 'own')
    const questions = [
      yesNo('fix_turn', `${FIX}\n${JSON.stringify({ earlierMessages: [], ...filled({ previousAnswer, replyingTo }), latestMessage })}`),
      yesNo('miss_1', `말 ${turnNo}가, AI가 이미 알았어야 하거나 했어야 할 것을 놓쳤다고 알려 주는가${mixed ? '\nquote와 pasted는 새 말이 아니므로 판정에서 뺀다.' : ''}`),
      ...(previousAnswer ? [
        yesNo('miss_2', MISS_2), yesNo('miss_3', MISS_3),
        choice('react_kind', `${reading(turnNo)}What kind of reaction to the assistant does it show?`, REACTION_KINDS),
        choice('react_strength', `${reading(turnNo)}How strong is the reaction to the assistant?`, REACTION_STRENGTHS),
        { type: 'predicate', name: 'react_blame', instructions: `${reading(turnNo)}${BLAME}` },
      ] : []),
    ]
    return {
      questions, input: { ...filled({ previousAnswer, replyingTo }), fresh: { no: turnNo, pieces } },
      read: probabilities => ({ turn: {
        fix: probabilities.fix_turn.yes, miss1: probabilities.miss_1.yes, miss2: probabilities.miss_2?.yes ?? null, miss3: probabilities.miss_3?.yes ?? null,
        kind: probabilities.react_kind ?? null, strength: probabilities.react_strength ?? null, blame: probabilities.react_blame ?? null,
      } }),
    }
  }
  const { pages, work, replies, latestMessage } = ask
  const key = index => `p${index}`
  const ids = new Map(pages.map((page, index) => [key(index), page.id]))
  const table = (from, to, described, none) => ({ ...Object.fromEntries(pages.slice(from, to).map((page, i) => [key(from + i), described ? page.text : ''])), none })
  const context = latestMessage ? { ...filled({ earlierMessages: ask.earlierMessages, previousAnswer: ask.previousAnswer, replyingTo: ask.replyingTo }), latestMessage } : {}
  let questions
  if (ask.stage === 'body') {
    const plain = PICK.replace('(listed by key in pages) ', '')
    questions = replies
      ? replies.map((item, i) => choice(`pick_${i}`, `Which wiki page does the assistant most need to read to answer this reply in latestMessage correctly or to do the work it asks for? Reply: ${item.reply}\nIt replies to: ${item.quote}`, table(0, pages.length, true, 'No page is needed: this reply can be handled without any of these.')))
      : [choice('pick_0', plain, table(0, pages.length, true, PICK_NONE))]
  } else {
    // More pages than one question can hold: even groups, each with its own none, in the same request.
    const groups = Math.ceil(pages.length / limits.group), size = Math.ceil(pages.length / groups)
    const [sentence, none] = work ? [`Which wiki page (listed by key in pages) does the assistant most need to read to do this work correctly? Work: ${work}`, 'No page is needed: this work can be done without any of these.'] : [PICK, PICK_NONE]
    questions = Array.from({ length: groups }, (_, i) => choice(`ask_${i}`, sentence, table(i * size, (i + 1) * size, false, none)))
  }
  return {
    questions, input: { ...(ask.stage === 'body' ? {} : { pages: Object.fromEntries(pages.map((page, index) => [key(index), page.text])) }), ...context },
    read: probabilities => ({ picks: questions.map(question => {
      const { none, ...rest } = probabilities[question.name]
      return { none, pages: Object.fromEntries(Object.entries(rest).map(([option, p]) => [ids.get(option), p])) }
    }) }),
  }
}

/** Every option exactly once, a sum of 1 (0.001 off is the provider's own rounding), the chosen option the largest, and no written text. Anything else is no answer at all. */
function readAnswers(result, questions) {
  if (result.usage.outputTokens > 0) return null
  const out = {}
  for (const question of questions) {
    const answer = result.answers[question.name]
    if (answer?.type !== question.type) return null
    if (question.type === 'predicate') { out[question.name] = answer.probability; continue }
    const given = new Map(answer.probabilities.map(row => [row.value, row.probability]))
    const values = question.choices.map(option => option.value)
    if (answer.probabilities.length !== values.length || values.some(value => !given.has(value))) return null
    if (Math.abs(values.reduce((sum, value) => sum + given.get(value), 0) - 1) > 0.001 + 1e-9 || given.get(answer.choice) !== Math.max(...given.values())) return null
    out[question.name] = Object.fromEntries(values.map(value => [value, given.get(value)]))
  }
  return out
}

/**
 * createDecisionRelayHttpHandler({ client, mode, port, limits, now }) -> async (req, res, url) => handled
 * client(): the Gemini Decision client (the thresholds of the callers were measured with that model) or null without a key. mode(): the person's decisionContext mode.
 * The monthly budget has no cap until the person sets one, so a caller that loops is stopped here: at most maxInFlight requests at once and maxPerMinute sent in any 60 seconds.
 */
export function createDecisionRelayHttpHandler({ client, mode, port, limits: overrides = {}, now = () => performance.now() } = {}) {
  if (typeof client !== 'function' || typeof mode !== 'function') throw new TypeError('client and mode are required')
  const limits = { ...DECISION_RELAY_LIMITS, ...overrides }
  // The texts are the caller's own conversation and its own wiki: the same classes its model already holds.
  const gate = createEgressGate(modelDataPermissions({ runActive: true, memoryScope: { allowedScopes: ['agent:egdesk-dev-wiki'] }, threadReply: true }))
  let inFlight = 0
  const sentAt = [] // when each request of the last minute was sent
  const admit = () => {
    const at = now()
    while (sentAt.length && at - sentAt[0] >= 60_000) sentAt.shift()
    if (inFlight >= limits.maxInFlight || sentAt.length >= limits.maxPerMinute) throw failure('rate_limited', 429)
    sentAt.push(at)
    inFlight += 1
    return true
  }
  return async (req, res, url) => {
    if (url.pathname !== DECISION_RELAY_PATH) return false
    const refuse = (status, code, extra = {}) => { sendJson(res, status, { ok: false, code, dispatched: false, ...extra }); return true }
    if (!guardBridgeRequest(req, port)) return refuse(403, 'loopback_required')
    if (req.method !== 'POST') return refuse(405, 'method_not_allowed')
    let ask, asked, admitted = false, wireTokens = 0
    const abort = new AbortController()
    const gone = () => { if (!res.writableFinished) abort.abort() }
    try {
      try { ask = readBody(await readJsonBody(req, { maxBytes: limits.bodyBytes }), limits) } catch (error) {
        if (error.relay) throw error
        throw failure(error?.code === 'BODY_TOO_LARGE' ? 'input_too_large' : 'invalid_request', error?.code === 'BODY_TOO_LARGE' ? 413 : 400)
      }
      if (mode() !== 'on') throw failure('decision_mode_off', 409)
      const target = client()
      if (!target) throw failure('not_configured', 409)
      asked = questionsFor(ask, limits)
      const request = { input: JSON.stringify(asked.input), questions: asked.questions }
      wireTokens = estimateInputTokens(JSON.stringify(request))
      if (wireTokens > limits.inputTokens) throw failure('input_too_large', 413)
      admitted = admit()
      res.once('close', gone)
      const kinds = [...(ask.stage === 'turn' ? [] : ['memory_page']), 'run_text', ...(ask.previousAnswer ? ['previous_reply'] : [])]
      const result = await gate.guardClient(target, kinds).decide({ ...request, timeoutMs: ask.timeoutMs, signal: abort.signal })
      const usage = { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens }
      const probabilities = readAnswers(result, asked.questions)
      if (!probabilities) return refuse(502, 'format', { dispatched: true, usage })
      sendJson(res, 200, { ok: true, stage: ask.stage, model: result.model, usage, latencyMs: Math.round(result.latencyMs), ...asked.read(probabilities) })
      return true
    } catch (error) {
      if (error.relay) return refuse(error.relay.status, error.relay.code)
      const code = DECISION_ERROR_CODES.includes(error?.code) ? error.code : 'server_error'
      if (['not_configured', 'budget_exceeded', 'evidence_unavailable'].includes(code)) return refuse(code === 'budget_exceeded' ? 429 : 409, code)
      // Sent without a usage report: the provider may have billed it, so the caller's own tally gets the same estimate the bridge's does.
      return refuse(code === 'timeout' ? 504 : 502, code, { dispatched: true, ...(['timeout', 'aborted', 'unreachable'].includes(code) ? { estimatedTokens: wireTokens } : {}) })
    } finally {
      if (admitted) inFlight -= 1
      res.off('close', gone)
    }
  }
}
