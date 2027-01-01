// POST /v1/decision/select: another local program (the dev-wiki plugin) asks EG-Desk's own Decision client a closed question. The key never leaves this process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { Readable } from 'node:stream'
import { createDecisionBudget, createDecisionClient } from './egdesk-decision-client.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { DECISION_RELAY_LIMITS, DECISION_RELAY_PATH, createDecisionRelayHttpHandler, decisionRelayEnabled } from './egdesk-decision-relay.mjs'

// assembled at run time so that no key-shaped text is in the repository
const KEY = ['AI', 'za', 'RELAYtest0123456789relayTEST'].join('')
const SECRET = ['s', 'k-', 'a1B2'.repeat(8)].join('')

/** A Gemini-shaped fake answer: every choice question gets `weights` (by option id) or an even split, every yes/no question gets `noul`. */
function answerAll(body, { weights = {}, noul = 0.1, usage = { total_input_tokens: 321, total_output_tokens: 0, total_tokens: 321 } } = {}) {
  const answers = {}
  for (const [id, question] of Object.entries(body.questions)) {
    if (question.type === 'noul') { answers[id] = { type: 'noul', noul, confidence: Math.max(noul, 1 - noul) }; continue }
    const ids = Object.keys(question.criteria), given = weights[id] ?? weights['*'] ?? {}
    const rest = ids.filter(option => given[option] === undefined)
    const left = 1 - Object.values(given).reduce((sum, p) => sum + p, 0)
    const probabilities = Object.fromEntries(ids.map(option => [option, given[option] ?? left / rest.length]))
    const choice = ids.reduce((best, option) => (probabilities[option] > probabilities[best] ? option : best))
    answers[id] = { type: 'choice', choice, probabilities, confidence: probabilities[choice] }
  }
  return { model: 'gemini-decision-2', answers, usage }
}

async function relay(t, { mode = 'on', key = KEY, reply = body => answerAll(body), budget = createDecisionBudget(), status = 200, hang = false, limits, now } = {}) {
  const sent = []
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    sent.push({ url, headers: init.headers, body, raw: init.body })
    if (hang) await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    return new Response(JSON.stringify(await reply(body)), { status, headers: { 'content-type': 'application/json' } })
  }
  const client = createDecisionClient({ provider: 'gemini', getApiKey: () => key, budget, fetchImpl })
  let handler
  const server = http.createServer(async (req, res) => {
    if (!await handler(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.writeHead(404); res.end('{"error":"Not found"}') }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address()
  handler = createDecisionRelayHttpHandler({ client: () => (key ? client : null), mode: () => mode, port, ...(limits ? { limits } : {}), ...(now ? { now } : {}) })
  const call = (body, { method = 'POST', headers = {}, path = DECISION_RELAY_PATH, signal } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, agent: false, signal, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } }, res => {
      let raw = ''
      res.setEncoding('utf8').on('data', chunk => { raw += chunk }).on('end', () => resolve({ status: res.statusCode, raw, headers: JSON.stringify(res.headers), data: JSON.parse(raw) }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body))
  })
  return { call, sent, budget }
}

const pages = count => Array.from({ length: count }, (_, i) => ({ id: `rule/page-${i}`, text: `Page ${i} - when ${i}` }))
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)

test('the switch: only the exact word on opens the route', () => {
  for (const value of [undefined, '', 'off', '1', 'true', 'ON']) assert.equal(decisionRelayEnabled({ EGDESK_DECISION_RELAY: value }), false)
  assert.equal(decisionRelayEnabled({ EGDESK_DECISION_RELAY: 'on' }), true)
})

test('catalog: the fixed question over the listed pages, probabilities by page id, and no key anywhere in the reply', async t => {
  const { call, sent } = await relay(t, { reply: body => answerAll(body, { weights: { ask_0: { p1: 0.7, none: 0.2 } } }) })
  const reply = await call({ v: 1, stage: 'catalog', pages: pages(3), latestMessage: 'where does the css freeze', previousAnswer: 'I will edit the file.', earlierMessages: ['first', 'second'] })
  assert.equal(reply.status, 200)
  assert.deepEqual(Object.keys(reply.data).sort(), ['latencyMs', 'model', 'ok', 'picks', 'stage', 'usage'])
  assert.deepEqual([reply.data.ok, reply.data.stage, reply.data.model, reply.data.usage], [true, 'catalog', 'gemini-decision-2', { inputTokens: 321, outputTokens: 0 }])
  assert.equal(reply.data.picks.length, 1)
  near(reply.data.picks[0].none, 0.2)
  near(reply.data.picks[0].pages['rule/page-1'], 0.7)
  assert.deepEqual(Object.keys(reply.data.picks[0].pages), ['rule/page-0', 'rule/page-1', 'rule/page-2'])
  const [{ body, headers, url }] = sent
  assert.equal(headers['x-goog-api-key'], KEY)
  assert.equal(new URL(url).hostname, 'generativelanguage.googleapis.com')
  for (const text of [reply.raw, reply.headers]) assert.equal(text.includes(KEY) || /goog|authorization/i.test(text), false)
  assert.equal(body.questions.ask_0.instructions, 'Which wiki page (listed by key in pages) does the assistant most need to read to answer latestMessage correctly or to do the work it asks for?')
  assert.deepEqual(body.questions.ask_0.criteria, { p0: '', p1: '', p2: '', none: 'No page is needed: latestMessage can be handled without any of these.' })
  const input = JSON.parse(body.input)
  assert.equal(Object.keys(input)[0], 'pages', 'the unchanging part comes first (provider cache)')
  assert.deepEqual(input, { pages: { p0: 'Page 0 - when 0', p1: 'Page 1 - when 1', p2: 'Page 2 - when 2' }, earlierMessages: ['first', 'second'], previousAnswer: 'I will edit the file.', latestMessage: 'where does the css freeze' })
})

test('catalog of 300 pages: two even groups (150 and 150) in one request, each with its own none', async t => {
  const { call, sent } = await relay(t)
  const reply = await call({ v: 1, stage: 'catalog', pages: pages(300), latestMessage: 'x' })
  assert.equal(sent.length, 1)
  assert.deepEqual(Object.values(sent[0].body.questions).map(question => Object.keys(question.criteria).length), [151, 151])
  assert.deepEqual(reply.data.picks.map(pick => Object.keys(pick.pages).length), [150, 150])
})

test('body: the first 500 characters travel as the option text; several replies become one question each', async t => {
  const { call, sent } = await relay(t)
  const one = await call({ v: 1, stage: 'body', pages: pages(2), latestMessage: 'x' })
  assert.equal(one.data.picks.length, 1)
  assert.deepEqual(sent[0].body.questions.pick_0, { type: 'choice', instructions: 'Which wiki page does the assistant most need to read to answer latestMessage correctly or to do the work it asks for?', criteria: { p0: 'Page 0 - when 0', p1: 'Page 1 - when 1', none: 'No page is needed: latestMessage can be handled without any of these.' } })
  assert.equal('pages' in JSON.parse(sent[0].body.input), false)
  const many = await call({ v: 1, stage: 'body', pages: pages(2), latestMessage: 'x', replies: [{ reply: 'yes', quote: 'A?' }, { reply: 'no', quote: 'B?' }] })
  assert.equal(many.data.picks.length, 2)
  assert.deepEqual([sent[1].body.questions.pick_1.instructions, sent[1].body.questions.pick_1.criteria.none], ['Which wiki page does the assistant most need to read to answer this reply in latestMessage correctly or to do the work it asks for? Reply: no\nIt replies to: B?', 'No page is needed: this reply can be handled without any of these.'])
  assert.equal((await call({ v: 1, stage: 'body', pages: pages(17), latestMessage: 'x' })).status, 400, 'at most 16 pages go to the second question')
})

test('review: three answers about the whole reply become one number, for work left open and for a cause nobody looked up, and the sentence to show is named even when its own none leads', async t => {
  const { call, sent } = await relay(t, { reply: body => answerAll(body, { noul: 0.3, weights: { '*': { none: 1 }, allowed_stop: { none: 0.8, u0: 0.2 },
    ending: { left: 0.9 }, ending_ko: { left: 0.6 }, deferred: { p2: 0.3, none: 0.6 }, handoff: { p1: 0.3, none: 0.6 },
    unchecked: { p1: 0.4, none: 0.6 }, rests_on: { guessed: 0.8, checked: 0.2 } } }) })
  const ask = { v: 1, stage: 'review', latestMessage: 'finish it', paragraphs: ['Fixed.', 'The check is for later.'], rules: [], earlierMessages: ['start'], background: { tasks: 1 }, at: '2026-01-02T00:00:00.000Z' }
  const { review } = (await call(ask)).data
  near(review.allowedStop, 0.2)
  near(review.left, (0.9 + 0.6 + 0.3) / 3)
  assert.equal(review.unchecked.sentence, 1)
  near(review.unchecked.probability, (0.4 + 0.8 + 0.3) / 3)
  // A plugin from before that check refuses a reply whose findings hold a kind it does not know.
  assert.deepEqual(review.findings.map(({ kind, sentence }) => [kind, sentence]), [['deferred', 2]])
  const { questions, input } = sent[0].body
  assert.deepEqual(JSON.parse(input).activeWork, { tasks: 1, crons: 0, delegated: 0 })
  for (const name of ['ending', 'ending_ko']) assert.deepEqual(Object.keys(questions[name].criteria), ['finished', 'answered', 'under_way', 'needs_person', 'stopped', 'left'])
  for (const wrong of [{ paragraphs: [] }, { paragraphs: Array(201).fill('One.') }, { question: 'x' }, { background: { tasks: -1 } }]) assert.equal((await call({ ...ask, ...wrong })).status, 400)
  assert.equal(sent.length, 1)
  const ruled = (await call({ ...ask, rules: ['no secrets'] })).data.review
  assert.deepEqual(Object.keys(sent[1].body.questions), ['allowed_stop', 'broken_0', 'rule_0'], 'the text of a rule never sits beside the questions about the whole reply')
  assert.deepEqual(['left', 'unchecked'].filter(name => name in ruled), [])
})

test('review: the reply the user had just read goes with a message that points at it, and without it every question stays word for word the same', async t => {
  const { call, sent } = await relay(t)
  const ask = { v: 1, stage: 'review', latestMessage: '그거 해 줘', paragraphs: ['화면을 고쳤습니다.'], rules: [] }
  for (const more of [{}, { previousAnswer: '표와 화면을 고치겠습니다. 이대로 할까요?' }, { previousAnswer: `열쇠는 ${SECRET} 입니다.` }]) assert.equal((await call({ ...ask, ...more })).status, 200)
  const [plain, above, hidden] = sent.map(({ body }) => ({ input: JSON.parse(body.input), questions: body.questions }))
  assert.equal('previousAnswer' in plain.input, false)
  assert.equal(above.input.previousAnswer, '표와 화면을 고치겠습니다. 이대로 할까요?')
  assert.deepEqual(Object.keys(plain.questions).filter(name => plain.questions[name].instructions !== above.questions[name].instructions), ['ending', 'ending_ko', 'can_go_on_ko'])
  assert.deepEqual(hidden, plain, 'a reply with a secret in it is left out')
  assert.equal((await call({ ...ask, previousAnswer: 7 })).status, 400)
})

test('asked: every question about to be shown is read against what the user already said, and the answer names the entry by its place', async t => {
  const { call, sent } = await relay(t, { reply: body => {
    const reply = answerAll(body, { noul: 0.9, weights: { answer_0: { s2: 0.8 }, answer_1: { none: 0.9 }, same_0: { none: 0.9 }, same_1: { w1: 0.7 } } })
    for (const [id, noul] of Object.entries({ told_0: 0.6, told_ko_0: 0.9, permission_0: 0.1 })) reply.answers[id] = { type: 'noul', noul, confidence: 0.9 }
    return reply
  } })
  const ask = { v: 1, stage: 'asked', at: '2026-01-02T03:00:00.000Z',
    cards: [{ question: 'Which colour for the header?', options: ['blue', 'grey'] }, { question: 'Merge it into main?' }],
    said: [{ at: '2026-01-02T00:00:00.000Z', from: 'here', text: 'the token is ' + SECRET }, { at: '2026-01-02T01:00:00.000Z', from: 'card', asked: 'Header colour?', text: 'grey' }, { from: 'here', text: 'blue, please' }],
    waiting: [{ question: 'Use ' + SECRET + '?' }, { question: 'May I merge?', options: ['yes', 'no'] }] }
  const reply = await call(ask)
  assert.equal(reply.status, 200)
  const [first, second] = reply.data.cards
  assert.deepEqual([first.said, first.probability, first.permission, first.waiting], [2, 0.8, 0.1, 1], 'an entry left out for a secret keeps its place')
  near(first.settled, (0.9 + 0.6 + 0.9) / 3)
  assert.deepEqual([second.permission, second.waiting, second.same], [0.9, 1, 0.7])
  const { questions, input, raw } = { ...sent[0].body, raw: sent[0].raw }
  assert.deepEqual(Object.keys(questions), [0, 1].flatMap(i => ['answer', 'settled', 'told', 'told_ko', 'permission', 'same'].map(name => `${name}_${i}`)))
  assert.deepEqual(Object.keys(questions.answer_0.criteria), ['s1', 's2', 'none'])
  assert.deepEqual(questions.same_0.criteria, { w1: 'May I merge?', none: 'None of these. They ask about another object or another decision.' })
  assert.deepEqual(Object.values(JSON.parse(input).said).map(({ answering, words }) => [answering, words]), [['Header colour?', 'grey'], [undefined, 'blue, please']])
  assert.equal(raw.includes(SECRET), false)
})

test('asked: a question with a secret in it, a list that is not closed, and a request with nothing to compare are refused before anything is sent', async t => {
  const { call, sent } = await relay(t)
  const ask = { v: 1, stage: 'asked', cards: [{ question: 'Which colour?', options: [] }], said: [{ from: 'here', text: 'blue' }] }
  for (const wrong of [{ cards: [] }, { cards: Array(5).fill(ask.cards[0]) }, { cards: [{ question: 'x', header: 'y' }] }, { said: [] }, { said: [{ from: 'someone', text: 'x' }] },
    { said: [{ from: 'here', text: 'x', at: 'today' }] }, { said: Array(33).fill(ask.said[0]) }, { waiting: Array(7).fill(ask.cards[0]) }, { at: 'now' }, { latestMessage: 'x' },
    { said: [{ from: 'here', text: 'my key ' + SECRET }] }]) assert.equal((await call({ ...ask, ...wrong })).status, 400, JSON.stringify(wrong).slice(0, 80))
  const secret = await call({ ...ask, cards: [{ question: 'Use ' + SECRET + '?' }] })
  assert.deepEqual([secret.status, sent.length], [422, 0])
  const alone = await call({ ...ask, said: [], waiting: [{ question: 'Which colour?' }] })
  assert.deepEqual([alone.status, alone.data.cards[0].said, alone.data.cards[0].waiting], [200, undefined, 0])
})

test('delegate: the work text is in the question and nothing of the conversation is asked for', async t => {
  const { call, sent } = await relay(t)
  assert.equal((await call({ v: 1, stage: 'delegate', pages: pages(2), work: 'fix the css' })).status, 200)
  assert.equal(sent[0].body.questions.ask_0.instructions, 'Which wiki page (listed by key in pages) does the assistant most need to read to do this work correctly? Work: fix the css')
  assert.equal(sent[0].body.questions.ask_0.criteria.none, 'No page is needed: this work can be done without any of these.')
})

test('turn: correction, three misses and three reactions in one request; without a previous answer only the first two are asked', async t => {
  const { call, sent } = await relay(t, { reply: body => answerAll(body, { noul: 0.45, weights: { fix_turn: { yes: 0.8 }, miss_1: { yes: 0.1 }, react_kind: { correction: 0.5, unclear: 0.2 }, react_strength: { strong: 0.3 } } }) })
  const pieces = [{ kind: 'quote', text: 'old line' }, { kind: 'own', text: 'no, not that one' }]
  const reply = await call({ v: 1, stage: 'turn', turnNo: 4, pieces, latestMessage: 'no, not that one', previousAnswer: 'Done.', replyingTo: 'old line' })
  assert.equal(reply.status, 200)
  const { turn } = reply.data
  assert.deepEqual(Object.keys(turn), ['fix', 'miss1', 'miss2', 'miss3', 'kind', 'strength', 'blame'])
  near(turn.fix, 0.8); near(turn.miss1, 0.1); near(turn.blame, 0.45); near(turn.kind.correction, 0.5); near(turn.strength.strong, 0.3)
  assert.deepEqual(Object.keys(turn.kind), ['praise', 'correction', 'complaint', 'urging', 'change', 'unclear', 'approval', 'ambiguous', 'none'])
  const { questions, input } = sent[0].body
  assert.deepEqual(Object.keys(questions), ['fix_turn', 'miss_1', 'miss_2', 'miss_3', 'react_kind', 'react_strength', 'react_blame'])
  assert.ok(questions.fix_turn.instructions.startsWith('If you say no, this message is lost and the user has to say it again. In latestMessage below, is the user correcting,'))
  assert.ok(questions.fix_turn.instructions.endsWith(JSON.stringify({ earlierMessages: [], previousAnswer: 'Done.', replyingTo: 'old line', latestMessage: 'no, not that one' })))
  assert.match(questions.miss_1.instructions, /^말 4가, AI가 이미 알았어야 하거나 했어야 할 것을 놓쳤다고 알려 주는가\nquote와 pasted는/)
  assert.match(questions.react_blame.instructions, /^Read only 말 4 \(the user's newest message, "fresh"\)\./)
  assert.deepEqual(JSON.parse(input).fresh, { no: 4, pieces })
  const alone = await call({ v: 1, stage: 'turn', pieces: [{ kind: 'own', text: 'hello there' }], latestMessage: 'hello there' })
  assert.deepEqual(Object.keys(sent[1].body.questions), ['fix_turn', 'miss_1'])
  assert.deepEqual([alone.data.turn.miss2, alone.data.turn.kind, alone.data.turn.blame], [null, null, null])
})

test('turn: react_kind.change needs consent, a configured client and a previous answer on this turn', async t => {
  const latestMessage = '앞으로는 요약을 먼저 써 줘.'
  const replyingTo = '항상 표부터 보여 줘.'
  const pieces = [{ kind: 'quote', text: replyingTo }, { kind: 'own', text: latestMessage }]
  const previousAnswer = '표를 먼저 보여 드렸습니다.'
  const sent = []
  let mode = 'on', configured = true, omitReaction = false
  async function decide(request) {
    sent.push(request)
    const answers = {}
    for (const { name, type, choices } of request.questions) {
      if (type === 'predicate') { answers[name] = { type, probability: 0 }; continue }
      const reaction = name === 'react_kind'
      if (reaction && omitReaction) continue
      const choice = reaction ? 'change' : name === 'react_strength' ? 'none' : 'no'
      const weights = reaction ? { change: 0.75, approval: 0.25 } : { [choice]: 1 }
      answers[name] = { type, choice, probabilities: choices.map(({ value }) => ({ value, probability: weights[value] ?? 0 })) }
    }
    return { answers, model: 'fake', latencyMs: 1, usage: { inputTokens: 10, outputTokens: 0 } }
  }
  const resolveClient = t.mock.fn(() => configured ? { decide } : null)
  const port = 12345
  const handler = createDecisionRelayHttpHandler({ client: resolveClient, mode: () => mode, port })
  const call = async answer => {
    const body = { v: 1, stage: 'turn', turnNo: 7, latestMessage, pieces, replyingTo, previousAnswer: answer }
    const req = Object.assign(Readable.from([JSON.stringify(body)]), {
      method: 'POST', url: DECISION_RELAY_PATH, headers: { host: `localhost:${port}`, 'content-type': 'application/json' },
    })
    const res = new EventEmitter()
    res.writeHead = status => { res.status = status }
    res.end = raw => { res.data = JSON.parse(raw) }
    assert.equal(await handler(req, res, { pathname: req.url }), true)
    return [res.status, res.data]
  }

  const [status, data] = await call(previousAnswer)
  assert.equal(status, 200)
  assert.deepEqual([data.turn.kind.change, data.turn.kind.approval, data.turn.kind.correction], [0.75, 0.25, 0])
  const reaction = sent[0].questions.find(q => q.name === 'react_kind')
  assert.match(reaction.choices.find(c => c.value === 'change').description, /changes or adds an instruction/)
  assert.match(reaction.instructions, /quote and pasted parts are not the user's own words/)
  assert.deepEqual(JSON.parse(sent[0].input), { previousAnswer, replyingTo, fresh: { no: 7, pieces } })

  for (const disabled of ['off', 'advisory']) {
    mode = disabled
    assert.deepEqual(await call(previousAnswer), [409, { ok: false, code: 'decision_mode_off', dispatched: false }], mode)
  }
  assert.equal(resolveClient.mock.callCount(), 1, 'revoked consent prevents even resolving the client')
  mode = 'on'
  configured = false
  assert.deepEqual(await call(previousAnswer), [409, { ok: false, code: 'not_configured', dispatched: false }])
  assert.equal(sent.length, 1)

  configured = true
  const [aloneStatus, alone] = await call('')
  assert.deepEqual([aloneStatus, alone.turn.kind], [200, null], 'a quoted line and replyingTo do not supply a previous answer')
  assert.equal(sent[1].questions.some(q => q.name === 'react_kind'), false)
  const [blankStatus, blank] = await call('   \n  ')
  assert.deepEqual([blankStatus, blank.turn.kind], [200, null])
  assert.equal(Object.hasOwn(JSON.parse(sent[2].input), 'previousAnswer'), false)
  omitReaction = true
  assert.deepEqual(await call(previousAnswer), [502, { ok: false, code: 'format', dispatched: true, usage: { inputTokens: 10, outputTokens: 0 } }])
  assert.equal(sent.length, 4)
})

test('review: a rule is judged over the whole answer, so breaking it in two sentences does not split the evidence', async t => {
  const none = { deferred: { none: 1 }, handoff: { none: 1 }, repeated_question: { none: 1 }, draft: { none: 1 }, delayed: { none: 1 }, allowed_stop: { none: 1 } }
  const judged = {
    broken_0: 0.98, rule_0: { p1: 0.1, p2: 0.46, p3: 0.42, none: 0.02 }, // broken twice
    broken_1: 0.98, rule_1: { p1: 0.3, none: 0.7 },                      // no sentence to point at
    broken_2: 0.4, rule_2: { p1: 0.9, none: 0.1 },                       // not broken as a whole
  }
  const { call, sent } = await relay(t, { reply: body => {
    const answer = answerAll(body, { weights: { ...none, ...judged } })
    for (const [name, yes] of Object.entries(judged)) if (typeof yes === 'number') answer.answers[name] = { type: 'noul', noul: yes, confidence: Math.max(yes, 1 - yes) }
    return answer
  } })
  const reply = await call({ v: 1, stage: 'review', latestMessage: 'write it up', paragraphs: ['One.', 'Two.', 'Three.'], rules: ['No filler.', 'No tables.', 'No jokes.'] })
  assert.equal(reply.status, 200)
  assert.deepEqual(reply.data.review.findings.filter(({ kind }) => kind === 'rule'), [{ kind: 'rule', sentence: 2, probability: 0.98, rule: 0 }])
  const { questions, input } = sent[0].body
  assert.equal(questions.broken_0.type, 'noul')
  assert.match(questions.broken_0.instructions, /any part of the answer.*rule r0/)
  assert.deepEqual(JSON.parse(input).rules, { r0: 'No filler.', r1: 'No tables.', r2: 'No jokes.' })
})

test('consent, key and budget: nothing is sent while the mode is off or only recording, without a key, or with the month used up', async t => {
  const ask = { v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }
  for (const mode of ['off', 'advisory']) {
    const { call, sent } = await relay(t, { mode })
    const reply = await call(ask)
    assert.deepEqual([reply.status, reply.data, sent.length], [409, { ok: false, code: 'decision_mode_off', dispatched: false }, 0], mode)
  }
  const bare = await relay(t, { key: '' })
  assert.deepEqual([(await bare.call(ask)).data, bare.sent.length], [{ ok: false, code: 'not_configured', dispatched: false }, 0])
  const spent = await relay(t, { budget: createDecisionBudget({ monthlyInputTokenCap: 10, initial: { month: new Date().toISOString().slice(0, 7), inputTokens: 10 } }) })
  assert.deepEqual([(await spent.call(ask)).data, spent.sent.length], [{ ok: false, code: 'budget_exceeded', dispatched: false }, 0])
})

test('secrets: the person\'s own words with one are refused before anything is sent; an older line with one is dropped; home paths and addresses are masked', async t => {
  const { call, sent } = await relay(t)
  for (const body of [{ stage: 'catalog', pages: pages(1), latestMessage: `key ${SECRET}` }, { stage: 'delegate', pages: pages(1), work: SECRET }, { stage: 'turn', pieces: [{ kind: 'own', text: SECRET }], latestMessage: 'x' }, { stage: 'body', pages: pages(1), latestMessage: 'x', replies: [{ reply: 'a', quote: SECRET }, { reply: 'b', quote: 'c' }] }]) {
    const reply = await call({ v: 1, ...body })
    assert.deepEqual([reply.status, reply.data], [422, { ok: false, code: 'secret_blocked', dispatched: false }])
  }
  assert.equal(sent.length, 0)
  const home = ['', 'Users', 'someone', 'work'].join('/')
  assert.equal((await call({ v: 1, stage: 'catalog', pages: [{ id: 'a', text: `T ${SECRET}` }], latestMessage: `see ${home}/a.mjs`, previousAnswer: `old ${SECRET}`, earlierMessages: [SECRET, 'fine'], replyingTo: SECRET })).status, 200)
  assert.equal(sent[0].raw.includes(SECRET) || sent[0].raw.includes('someone'), false)
  assert.deepEqual(JSON.parse(sent[0].body.input), { pages: { p0: 'T [key]' }, earlierMessages: ['fine'], latestMessage: 'see ~/work/a.mjs' })
})

test('a password said in a sentence is a secret too; talk about passwords is not', async t => {
  const { call, sent } = await relay(t)
  const said = ['비밀번호는 ', 'qwer1234', '야'].join(''), ask = { v: 1, stage: 'catalog', pages: pages(1) }
  for (const latestMessage of [said, said.normalize('NFD'), ['the password is ', 'hunter2x'].join('')]) {
    assert.deepEqual((await call({ ...ask, latestMessage })).data, { ok: false, code: 'secret_blocked', dispatched: false })
  }
  assert.equal(sent.length, 0)
  const latestMessage = '비밀번호는 sha256으로 저장하고 8자 이상이어야 해'
  assert.equal((await call({ ...ask, latestMessage, earlierMessages: [said, 'fine'] })).status, 200)
  assert.deepEqual(JSON.parse(sent[0].body.input), { pages: { p0: 'Page 0 - when 0' }, earlierMessages: ['fine'], latestMessage })
})

test('an address with a password in it is a secret too; an ordinary link with a query is not', async t => {
  const { call, sent } = await relay(t)
  const login = 'http://someone:plain-word@127.0.0.1:41236/x', ask = { v: 1, stage: 'catalog', pages: pages(1) }
  for (const body of [{ ...ask, latestMessage: `open ${login}` }, { v: 1, stage: 'delegate', pages: pages(1), work: `open ${login}` }, { v: 1, stage: 'turn', pieces: [{ kind: 'quote', text: login }, { kind: 'own', text: 'x' }], latestMessage: 'x' }]) {
    const reply = await call(body)
    assert.deepEqual([reply.status, reply.data], [422, { ok: false, code: 'secret_blocked', dispatched: false }])
    assert.equal(reply.raw.includes('plain-word'), false)
  }
  assert.equal(sent.length, 0)
  assert.equal((await call({ ...ask, latestMessage: 'see https://example.test/a?b=1', previousAnswer: `old ${login}`, earlierMessages: [login, 'fine'] })).status, 200)
  assert.deepEqual(JSON.parse(sent[0].body.input), { pages: { p0: 'Page 0 - when 0' }, earlierMessages: ['fine'], latestMessage: 'see [url]' })
})

test('at once: a request over the limit waits a second in line, is refused before anything is sent, and a finished one gives its place back', async t => {
  assert.deepEqual([DECISION_RELAY_LIMITS.maxInFlight, DECISION_RELAY_LIMITS.maxPerMinute], [6, 60])
  const { call, sent } = await relay(t, { hang: true })
  const ask = { v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }
  const callers = Array.from({ length: 6 }, () => new AbortController())
  const held = callers.map(({ signal }) => call(ask, { signal }).catch(error => error.name))
  while (sent.length < 6) await new Promise(resolve => setTimeout(resolve, 5))
  const over = await call(ask)
  assert.deepEqual([over.status, over.data, sent.length], [429, { ok: false, code: 'rate_limited', dispatched: false }, 6])
  callers[0].abort()
  assert.equal(await held[0], 'AbortError')
  let next
  for (let i = 0; i < 100 && (next = await call({ ...ask, timeoutMs: 40 })).status === 429; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual([next.status, next.data.code, sent.length], [504, 'timeout', 7])
  assert.deepEqual([(await call({ ...ask, timeoutMs: 40 })).status, sent.length], [504, 8], 'a timeout gives its place back too')
  for (const caller of callers) caller.abort()
  await Promise.all(held)
})

const review = { v: 1, stage: 'review', timeoutMs: 5000, latestMessage: 'finish it', paragraphs: ['Fixed.'], rules: ['No filler.'] }
const pick = { v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }
const until = async ready => { while (!ready()) await new Promise(resolve => setTimeout(resolve, 5)) }

test('answers that end together: every check gets its turn, never the last place, and a question asked meanwhile goes first', async t => {
  const running = []
  let most = 0
  const { call, sent } = await relay(t, { reply: async body => {
    await new Promise(finish => { running.push(finish); most = Math.max(most, running.length) })
    return answerAll(body)
  } })
  const isPick = ({ body }) => JSON.parse(body.input).pages !== undefined
  const checks = Array.from({ length: 16 }, () => call(review))
  await until(() => running.length === 5)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(sent.length, 5, 'the sixth place is kept for everything that is not an answer check')
  const questions = [call(pick)]
  await until(() => sent.length === 6)
  questions.push(call(pick))
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(sent.length, 6)
  running.shift()()
  await until(() => sent.length === 7)
  assert.deepEqual(sent.map(isPick), [false, false, false, false, false, true, true], 'the second question passes the eleven checks that came before it')
  while (sent.length < 18 || running.length) { running.shift()?.(); await new Promise(resolve => setTimeout(resolve, 1)) }
  assert.deepEqual([(await Promise.all([...checks, ...questions])).filter(({ status }) => status === 200).length, most], [18, 6])
})

test('in line: a caller that leaves is never sent, a check stops waiting while the model still has time, and the wait comes out of its own time', async t => {
  let clock = 0
  const { call, sent } = await relay(t, { hang: true, now: () => clock, limits: { maxInFlight: 2, answerMs: 1500 } })
  const first = new AbortController(), gone = new AbortController()
  const held = call(review, { signal: first.signal }).catch(error => error.name)
  await until(() => sent.length === 1)
  const left = call(review, { signal: gone.signal }).catch(error => error.name)
  const short = await call({ ...review, timeoutMs: 1520 })
  assert.deepEqual([short.status, short.data, sent.length], [429, { ok: false, code: 'rate_limited', dispatched: false }, 1])
  gone.abort()
  assert.equal(await left, 'AbortError')
  const next = call(review)
  await new Promise(resolve => setTimeout(resolve, 40))
  clock += 4960
  first.abort()
  assert.equal(await held, 'AbortError')
  const started = performance.now()
  assert.deepEqual([(await next).data.code, sent.length], ['timeout', 2])
  assert.ok(performance.now() - started < 3000, 'forty milliseconds were left of the five seconds')
})

test('per minute: answer checks leave the last sends of a minute to everything else', async t => {
  const { call, sent } = await relay(t, { limits: { maxPerMinute: 4, keptPerMinute: 2 } })
  const status = async body => (await call(body)).status
  assert.deepEqual([await status(review), await status(review), await status(review)], [200, 200, 429])
  assert.deepEqual([await status(pick), await status(pick), await status(pick), sent.length], [200, 200, 429, 4])
})

test('per minute: only what was sent is counted, over the last 60 seconds', async t => {
  let clock = 1000
  const { call, sent } = await relay(t, { limits: { maxPerMinute: 2 }, now: () => clock })
  const ask = { v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }
  const status = async body => (await call(body)).status
  for (let i = 0; i < 3; i += 1) assert.deepEqual([await status({ ...ask, latestMessage: SECRET }), await status({ ...ask, pages: [] })], [422, 400])
  assert.equal(await status(ask), 200)
  clock += 30_000
  assert.equal(await status(ask), 200)
  const over = await call(ask)
  assert.deepEqual([over.status, over.data, sent.length], [429, { ok: false, code: 'rate_limited', dispatched: false }, 2])
  clock += 29_999
  assert.equal(await status(ask), 429)
  clock += 1
  assert.deepEqual([await status(ask), await status(ask), sent.length], [200, 429, 3], 'the first one is a minute old, the second is not')
})

test('failures are closed words: provider errors, a malformed distribution, a refused prompt, a timeout; none of the provider\'s text comes back', async t => {
  const ask = { v: 1, stage: 'catalog', pages: pages(2), latestMessage: 'x' }
  for (const [status, code] of [[401, 'invalid_key'], [429, 'rate_limited'], [500, 'server_error']]) {
    const { call } = await relay(t, { status, reply: () => ({ error: { code: status, message: `LEAK ${KEY}`, status: 'X' } }) })
    const reply = await call(ask)
    assert.deepEqual([reply.status, reply.data], [502, { ok: false, code, dispatched: true }], code)
    assert.equal(reply.raw.includes('LEAK'), false)
  }
  const wrong = {
    'sum 1.02': body => { const out = answerAll(body, { weights: { '*': { p0: 0.5 } } }); out.answers.ask_0.probabilities.p1 += 0.02; return out },
    'an option is missing': body => { const out = answerAll(body, { weights: { '*': { p0: 1, p1: 0, none: 0 } } }); delete out.answers.ask_0.probabilities.p1; return out },
    'the choice is not the largest': body => { const out = answerAll(body, { weights: { '*': { p0: 0.9 } } }); out.answers.ask_0.choice = 'p1'; return out },
    'no answer': body => ({ ...answerAll(body), answers: {} }),
    'it wrote text': body => answerAll(body, { usage: { total_input_tokens: 321, total_output_tokens: 9, total_tokens: 330 } }),
  }
  for (const [name, reply] of Object.entries(wrong)) {
    const { call } = await relay(t, { reply })
    assert.deepEqual((await call(ask)).data, { ok: false, code: 'format', dispatched: true, usage: { inputTokens: 321, outputTokens: name === 'it wrote text' ? 9 : 0 } }, name)
  }
  const rounded = await relay(t, { reply: body => { const out = answerAll(body, { weights: { '*': { p0: 0.5, p1: 0.3, none: 0.199 } } }); return out } })
  assert.equal((await rounded.call(ask)).status, 200, 'a sum of 0.999 is the provider\'s own rounding')
  const blocked = await relay(t, { reply: () => ({ prompt_feedback: { block_reason: 'safety' }, usage: { total_input_tokens: 5 } }) })
  assert.deepEqual((await blocked.call(ask)).data, { ok: false, code: 'invalid_request', dispatched: true })
  const slow = await relay(t, { hang: true })
  const late = await slow.call({ ...ask, timeoutMs: 60 })
  assert.deepEqual([late.status, late.data.code, late.data.dispatched, late.data.estimatedTokens > 0], [504, 'timeout', true, true])
})

test('a caller that hangs up cancels the paid request', async t => {
  const { call, sent, budget } = await relay(t, { hang: true })
  const abort = new AbortController()
  const gone = call({ v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }, { signal: abort.signal }).catch(error => error.name)
  while (!sent.length) await new Promise(resolve => setTimeout(resolve, 5))
  abort.abort()
  assert.equal(await gone, 'AbortError')
  for (let i = 0; i < 100 && !budget.snapshot().unmeteredRequests; i += 1) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(budget.snapshot().unmeteredRequests, 1)
})

test('the door: POST only, this machine only, a closed body', async t => {
  const { call, sent } = await relay(t, { limits: { bodyBytes: 4000 } })
  const ask = { v: 1, stage: 'catalog', pages: pages(1), latestMessage: 'x' }
  assert.deepEqual([(await call(undefined, { method: 'GET' })).status, (await call(ask, { path: `${DECISION_RELAY_PATH}/x` })).status], [405, 404])
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { host: 'evil.example' }]) assert.equal((await call(ask, { headers })).status, 403)
  assert.equal((await call({ ...ask, latestMessage: 'x'.repeat(5000) })).status, 413)
  const bad = [{ ...ask, v: 2 }, { ...ask, stage: 'chat' }, { ...ask, instructions: 'write a poem' }, { ...ask, questions: [] }, { ...ask, model: 'x' }, { ...ask, pages: [] }, { ...ask, pages: [{ id: 'a b', text: 'x' }] }, { ...ask, pages: [{ id: 'a', text: 'x' }, { id: 'a', text: 'y' }] },
    { ...ask, pages: [{ id: 'a', text: 'x', note: 1 }] }, { ...ask, latestMessage: '' }, { ...ask, work: 'x' }, { ...ask, replies: [] }, { ...ask, timeoutMs: 0 }, { ...ask, timeoutMs: 60_000 }, { ...ask, stage: 'delegate' }, { v: 1, stage: 'turn', latestMessage: 'x' }, '[]', '{']
  for (const body of bad) {
    const reply = await call(body)
    assert.deepEqual([reply.status, reply.data.ok, reply.data.code], [400, false, 'invalid_request'], JSON.stringify(body).slice(0, 80))
  }
  assert.equal(sent.length, 0)
})

test('the bridge wires it once, behind the switch, with the Gemini client only, and it is registered with the shared rules', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /const handleDecisionRelayHttp = !decisionRelayEnabled\(process\.env\) \? null : createDecisionRelayHttpHandler\(\{/)
  assert.match(bridge, /if \(handleDecisionRelayHttp && await handleDecisionRelayHttp\(req, res, url\)\) return/)
  const resolver = bridge.match(/function resolveDecisionRelayClient\(\) \{[\s\S]*?\n\}/)[0]
  assert.equal(/decisionClient\b/.test(resolver), false, 'never the client that may fall back to another company')
  assert.ok(EGRESS_SITES['egdesk-decision-relay.mjs'].some(line => line.startsWith('run_text')))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_DECISION_RELAY'))
})
