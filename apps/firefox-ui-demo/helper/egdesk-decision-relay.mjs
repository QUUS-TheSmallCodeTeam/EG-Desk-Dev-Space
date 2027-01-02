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
import { SPOKEN_SECRET } from './egdesk-spoken-secret.mjs'
import { answerReviewQuestions } from './egdesk-answer-review-questions.mjs'
import { ASKED_BEFORE_SOURCES, askedBeforeQuestions } from './egdesk-asked-before-questions.mjs'

export const DECISION_RELAY_FLAG = 'EGDESK_DECISION_RELAY'
export const decisionRelayEnabled = (env = process.env) => env?.[DECISION_RELAY_FLAG] === 'on'
export const DECISION_RELAY_PATH = '/v1/decision/select'
export const DECISION_RELAY_LIMITS = Object.freeze({ bodyBytes: 1024 * 1024, inputTokens: 262_144, timeoutMs: 7000, pages: 2000, bodyPages: 16, pageText: 1600, group: 254, message: 20_000, previous: 2000, earlier: 6, earlierText: 600, replies: 12, replyText: 600, pieces: 40, maxInFlight: 6, maxPerMinute: 60,
  keptInFlight: 1, keptPerMinute: 12, waitMs: 1000, answerMs: 1500 })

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
  plan: ['pages', 'works'],
  turn: ['turnNo', 'pieces', 'previousAnswer', 'replyingTo', 'latestMessage', 'topicMessages', 'topicTree', 'turnPairs'],
  review: ['latestMessage', 'paragraphs', 'rules', 'earlierMessages', 'background', 'at', 'terms', 'previousAnswer'],
  asked: ['cards', 'said', 'waiting', 'at'],
})
const PAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const PIECE_KINDS = ['own', 'quote', 'pasted']
const HOME = /(?<![A-Za-z0-9])\/(?:Users|home)\/[^/\s"'`<>:]+/g

const failure = (code, status) => Object.assign(new Error(code), { relay: { code, status } })
const invalid = () => failure('invalid_request', 400)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
// scheme://user:password@host. The shared mask files it under [url] together with every link that has a query, so it is looked for on its own.
const LOGIN_URL = /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@/i
const hasSecret = text => LOGIN_URL.test(text) || SPOKEN_SECRET.test(text.normalize('NFC')) || secretsIn(text).some(kind => kind === '[key]' || kind === '[token]')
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
function readTime(value) {
  if (value !== undefined && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value)))) throw invalid()
  return value
}
const only = (item, keys) => { if (!isObject(item) || Object.keys(item).some(key => !keys.includes(key))) throw invalid(); return item }

function readBody(body, limits) {
  if (body.v !== 1 || !Object.hasOwn(FIELDS, body.stage)) throw invalid()
  const { stage } = body
  if (Object.keys(body).some(key => !['v', 'stage', 'timeoutMs', ...FIELDS[stage]].includes(key))) throw invalid()
  const timeoutMs = body.timeoutMs ?? limits.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limits.timeoutMs) throw invalid()
  const out = { stage, timeoutMs }
  if (stage === 'review') {
    const latestMessage = own(body.latestMessage, 2000, { required: true })
    // "paragraphs" is the original wire name. Each entry now holds a sentence.
    const paragraphs = readList(body.paragraphs, 200, text => own(text, 400, { required: true }))
    const rules = readList(body.rules, 10, text => own(text, 700, { required: true }))
    if (!paragraphs.length) throw invalid()
    const earlierMessages = readList(body.earlierMessages ?? [], 6, text => older(text, 1200)).filter(Boolean)
    const terms = readList(body.terms ?? [], 18, text => own(text, 60, { required: true }))
    if (body.background !== undefined && (!isObject(body.background) ||
        Object.keys(body.background).some(key => !['tasks', 'crons', 'delegated'].includes(key)) ||
        Object.values(body.background).some(n => !Number.isSafeInteger(n) || n < 0 || n > 1000))) throw invalid()
    const background = { tasks: 0, crons: 0, delegated: 0, ...body.background }
    return { ...out, latestMessage, paragraphs, rules, earlierMessages, background, at: readTime(body.at), terms, previousAnswer: older(body.previousAnswer, limits.previous) }
  }
  if (stage === 'asked') {
    // The answer names an entry by its place, so an entry that is not sent keeps its place as an empty text.
    const card = read => item => ({ question: read(only(item, ['question', 'options']).question, 600), options: readList(item.options ?? [], 8, text => read(text, 200)).filter(Boolean) })
    const cards = readList(body.cards, 4, card((text, max) => own(text, max, { required: true })))
    const said = readList(body.said ?? [], 32, item => {
      if (!ASKED_BEFORE_SOURCES.includes(only(item, ['at', 'from', 'asked', 'text']).from)) throw invalid()
      return { at: readTime(item.at), from: item.from, asked: older(item.asked, 300), text: older(item.text, 500) }
    })
    const waiting = readList(body.waiting ?? [], 6, card(older))
    if (!cards.length || !(said.some(entry => entry.text) || waiting.some(board => board.question))) throw invalid()
    return { ...out, cards, said, waiting, at: readTime(body.at) }
  }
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
  if (stage === 'plan') {
    const works = readList(body.works, 16, text => own(text, 2000, { required: true }))
    if (!works.length) throw invalid()
    return { ...out, works }
  }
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
    out.topicMessages = body.topicMessages === undefined ? [] : readList(body.topicMessages, 20, text => older(text, limits.earlierText))
    out.topicTree = body.topicTree === undefined ? [] : readList(body.topicTree, 10, item => {
      if (!isObject(item) || typeof item.id !== 'string' || !PAGE_ID.test(item.id)) throw invalid()
      const parent = item.parent === null || item.parent === undefined ? null : (typeof item.parent === 'string' && PAGE_ID.test(item.parent) ? item.parent : null)
      return { id: item.id, parent, summary: older(item.summary ?? '', 200) }
    }).filter(item => item.summary)
    out.turnPairs = body.turnPairs === undefined ? [] : readList(body.turnPairs, 10, item => {
      if (!isObject(item) || !Number.isInteger(item.n) || item.n < 1 || item.n > 1_000_000) throw invalid()
      const topic = typeof item.topic === 'string' && PAGE_ID.test(item.topic) ? item.topic : ''
      return { n: item.n, topic, user: older(item.user ?? '', 240), final: older(item.final ?? '', 240) }
    }).filter(item => item.user)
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
  if (ask.stage === 'review') return answerReviewQuestions(ask)
  if (ask.stage === 'asked') return askedBeforeQuestions(ask)
  if (ask.stage === 'turn') {
    const { turnNo, pieces, latestMessage, replyingTo } = ask
    const topicMessages = ask.topicMessages
    const topicTree = ask.topicTree ?? []
    const turnPairs = ask.turnPairs ?? []
    const previousAnswer = ask.previousAnswer?.trim() ? ask.previousAnswer : undefined
    const mixed = pieces.some(piece => piece.kind !== 'own')
    const treeChoices = topicTree.length ? {
      ...Object.fromEntries(topicTree.flatMap(item => [[`existing:${item.id}`, `Continue or return to topic ${item.id}`], [`split:${item.id}`, `Split a child sub-topic under ${item.id}`]])),
      separate: 'Start an independent separate topic',
      none: 'Uncertain or insufficient context (abstain)',
    } : null
    const questions = [
      yesNo('fix_turn', `${FIX}\n${JSON.stringify({ earlierMessages: [], ...filled({ previousAnswer, replyingTo }), latestMessage })}`),
      yesNo('miss_1', `말 ${turnNo}가, AI가 이미 알았어야 하거나 했어야 할 것을 놓쳤다고 알려 주는가${mixed ? '\nquote와 pasted는 새 말이 아니므로 판정에서 뺀다.' : ''}`),
      ...(topicMessages.some(Boolean) ? [choice('topic', 'Choose the earliest prior message on the same subject as fresh. Choose new if fresh starts a different subject. If uncertain, keep the latest prior subject.',
        { ...Object.fromEntries(topicMessages.flatMap((message, i) => message ? [[`n${i}`, '']] : [])), new: 'Fresh starts a different subject' })] : []),
      ...(treeChoices ? [choice('tree_route', 'Route fresh into the topic tree: continue/return to an existing topic, split a child topic under a parent, start a separate topic, or abstain if unclear.', treeChoices)] : []),
      ...turnPairs.map(pair => yesNo(`tree_need_${pair.n}`, `Is prior turn ${pair.n} (${pair.user}) required to answer fresh accurately?`)),
      ...(previousAnswer ? [
        yesNo('miss_2', MISS_2), yesNo('miss_3', MISS_3),
        choice('react_kind', `${reading(turnNo)}What kind of reaction to the assistant does it show?`, REACTION_KINDS),
        choice('react_strength', `${reading(turnNo)}How strong is the reaction to the assistant?`, REACTION_STRENGTHS),
        { type: 'predicate', name: 'react_blame', instructions: `${reading(turnNo)}${BLAME}` },
      ] : []),
    ]
    return {
      questions, input: { ...filled({ previousAnswer, replyingTo, topicMessages, topicTree, turnPairs }), fresh: { no: turnNo, pieces } },
      read: probabilities => ({ turn: {
        fix: probabilities.fix_turn.yes, miss1: probabilities.miss_1.yes, miss2: probabilities.miss_2?.yes ?? null, miss3: probabilities.miss_3?.yes ?? null,
        kind: probabilities.react_kind ?? null, strength: probabilities.react_strength ?? null, blame: probabilities.react_blame ?? null,
        ...(probabilities.topic && { topic: Object.entries(probabilities.topic).reduce((best, next) => next[1] > best[1] ? next : best)[0] }),
        ...(probabilities.tree_route && (() => {
          const ranked = Object.entries(probabilities.tree_route).sort((a, b) => b[1] - a[1])
          const top = ranked[0], second = ranked[1]
          const chosen = top && top[0] !== 'none' && top[1] >= 0.5 && top[1] > (second?.[1] ?? 0) ? top[0] : 'abstain'
          return { topicRoute: chosen }
        })()),
        ...(turnPairs.length && { topicNeed: turnPairs.filter(pair => (probabilities[`tree_need_${pair.n}`]?.yes ?? 0) >= 0.65).map(pair => pair.n) }),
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
    questions = (ask.works ?? [work]).flatMap((task, row) => {
      const [sentence, none] = task ? [`Which wiki page (listed by key in pages) does the assistant most need to read to do this work correctly? Work: ${task}`, 'No page is needed: this work can be done without any of these.'] : [PICK, PICK_NONE]
      return Array.from({ length: groups }, (_, i) => choice(`ask_${row * groups + i}`, sentence, table(i * size, (i + 1) * size, false, none)))
    })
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
 * One answer check is several requests, so a few answers that end together need more than maxInFlight. A request without a place waits in line instead of being refused.
 * Answer checks step back: they stand behind everything else in the line and never take the last keptInFlight places or the last keptPerMinute sends of a minute.
 * They wait until answerMs of their own time is left for the model. Everything else holds up a message or a tool call, so it waits waitMs at most.
 */
export function createDecisionRelayHttpHandler({ client, mode, port, limits: overrides = {}, now = () => performance.now() } = {}) {
  if (typeof client !== 'function' || typeof mode !== 'function') throw new TypeError('client and mode are required')
  const limits = { ...DECISION_RELAY_LIMITS, ...overrides }
  // The texts are the caller's own conversation and its own wiki: the same classes its model already holds.
  const gate = createEgressGate(modelDataPermissions({ runActive: true, memoryScope: { allowedScopes: ['agent:egdesk-dev-wiki'] }, threadReply: true }))
  let inFlight = 0, reviews = 0
  const sentAt = [] // when each request of the last minute was sent
  const line = [] // requests waiting for a place, answer checks last
  const full = review => inFlight >= limits.maxInFlight || (review && reviews >= limits.maxInFlight - limits.keptInFlight)
  const enter = review => {
    sentAt.push(now())
    inFlight += 1
    if (review) reviews += 1
  }
  const leave = review => {
    inFlight -= 1
    if (review) reviews -= 1
    for (const one of [...line]) if (!full(one.review)) one.go()
  }
  const admit = async (review, timeoutMs, signal) => {
    const at = now()
    while (sentAt.length && at - sentAt[0] >= 60_000) sentAt.shift()
    if (sentAt.length + line.length >= limits.maxPerMinute - (review ? limits.keptPerMinute : 0)) throw failure('rate_limited', 429)
    if (!full(review)) return enter(review)
    const longest = timeoutMs - limits.answerMs
    await new Promise((resolve, reject) => {
      const out = settle => {
        clearTimeout(timer)
        signal.removeEventListener('abort', refuse)
        line.splice(line.indexOf(one), 1)
        settle()
      }
      const refuse = () => out(() => reject(failure('rate_limited', 429)))
      const one = { review, go: () => out(() => { enter(review); resolve() }) }
      const timer = setTimeout(refuse, review ? longest : Math.min(limits.waitMs, longest))
      signal.addEventListener('abort', refuse, { once: true })
      const behind = review ? -1 : line.findIndex(other => other.review)
      line.splice(behind < 0 ? line.length : behind, 0, one)
    })
  }
  return async (req, res, url) => {
    if (url.pathname !== DECISION_RELAY_PATH) return false
    const refuse = (status, code, extra = {}) => { sendJson(res, status, { ok: false, code, dispatched: false, ...extra }); return true }
    if (!guardBridgeRequest(req, port)) return refuse(403, 'loopback_required')
    if (req.method !== 'POST') return refuse(405, 'method_not_allowed')
    let ask, asked, admitted, wireTokens = 0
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
      res.once('close', gone)
      const review = ask.stage === 'review', arrived = now()
      await admit(review, ask.timeoutMs, abort.signal)
      admitted = () => leave(review)
      const timeoutMs = Math.max(1, Math.round(ask.timeoutMs - (now() - arrived)))
      const memory = ask.stage === 'review' ? ask.rules.length > 0 : ask.stage === 'asked' ? ask.said.some(entry => entry.from === 'decision') : ask.stage !== 'turn'
      const kinds = [...(memory ? ['memory_page'] : []), 'run_text', ...(ask.previousAnswer || ask.stage === 'review' ? ['previous_reply'] : [])]
      const result = await gate.guardClient(target, kinds).decide({ ...request, timeoutMs, signal: abort.signal })
      const usage = { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens,
        ...(result.usage.cachedTokens > 0 && { cachedTokens: result.usage.cachedTokens }) }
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
      admitted?.()
      res.off('close', gone)
    }
  }
}
