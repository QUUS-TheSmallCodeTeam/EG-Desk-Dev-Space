// Memory step 3, part 3 (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, provisional name, default off): the first choice is made from titles and summaries; a record whose
// score was close to the bar is judged once more on the opening of its text. The second request uses only what is left of the turn's own context budget: when that
// is too little, or the answer does not come in time, the first choice stands and the turn goes on time.
// Every company and record below is made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { DECISION_CONTEXT_KEY, prepareTurnContext } from './egdesk-context-setup.mjs'
import { callKindOf } from './egdesk-decision-call-log.mjs'
import { TWO_PASS_DEFAULTS, isAmbiguousScoredRow, loadTwoPassExcerpts, refineTurnContext } from './egdesk-context-two-pass.mjs'
import { answerFrom, itemsIn, topicWorld } from './egdesk-context-topic.support.mjs'

const doc = (n, title, text, over = {}) => ({ id: `ontology:${n}`, title, summary: `${title} 요약`, loadText: () => text, ...over })
const QUOTE = doc('quote', '하늘테크 견적', '# 하늘테크 견적\n\n설치비 48만 원, 부가세 별도. 유효 기간은 한 달이다.')
const DUE = doc('due', '바다산업 납기', '# 바다산업 납기\n\n납기는 3월 7일이고 분납이 가능하다고 했다.')
const row = (candidate, probability, over = {}) => ({ candidate: { kind: 'document', mandatory: false, mayRead: null, ...candidate }, probability, threshold: 0.5, reason: probability >= 0.5 ? 'scored' : null, unknown: false, ...over })

// ---- which rows, which text ----
test('only a record close to the bar is judged again, and only an ontology record', () => {
  const near = p => isAmbiguousScoredRow(row(QUOTE, p))
  assert.deepEqual([0.24, 0.25, 0.49, 0.5, 0.64, 0.65].map(near), [false, true, true, true, true, false])
  assert.equal(isAmbiguousScoredRow(row(QUOTE, 0.6, { threshold: 0.8, reason: null })), true, 'the bar of this row counts, not the ordinary one')
  assert.equal(isAmbiguousScoredRow(row({ ...QUOTE, id: 'ontology-snapshot:s1' }, 0.4)), true)
  for (const id of ['workspace:notes.md', 'place:board-1', 'board:b1', 'memory-selection:0', 'memory-lookup:0', 'conversation:recent', 'browser:1', 'file:a']) {
    assert.equal(isAmbiguousScoredRow(row({ ...QUOTE, id }, 0.4)), false, `${id}: its text is not for the decision model`)
  }
  assert.equal(isAmbiguousScoredRow(row({ ...QUOTE, mayRead: () => true }, 0.4)), false, 'a guarded one')
  assert.equal(isAmbiguousScoredRow(row({ ...QUOTE, loadText: null }, 0.4)), false, 'one with no text of its own')
  assert.equal(isAmbiguousScoredRow(row(QUOTE, null, { unknown: true })), false, 'one that was not answered')
  for (const reason of ['mandatory', 'mentioned', 'corrected']) assert.equal(isAmbiguousScoredRow(row(QUOTE, 0.4, { reason })), false, `${reason}: nobody asked the model about it`)
})

test('an excerpt is the masked opening of the text, never cut inside a character, and only when it says more than the summary', async () => {
  const key = ['sk', 'a'.repeat(40)].join('-')
  const long = `머리말 ${key} ${'가'.repeat(700)}`
  const [one] = await loadTwoPassExcerpts([row(doc('a', '긴 글', long), 0.4)])
  assert.ok(!one.text.includes(key.slice(0, 20)) && one.text.includes('머리말'))
  assert.ok(one.text.length <= TWO_PASS_DEFAULTS.excerptChars)
  const [emoji] = await loadTwoPassExcerpts([row(doc('b', '그림 글', 'a' + '\u{1F600}'.repeat(400)), 0.4)])
  assert.ok(emoji.text.isWellFormed())
  const same = doc('c', '짧은 사실', '# 짧은 사실\n\n설치비는 48만 원', { summary: '설치비는 48만 원' })
  const broken = doc('d', '깨진 글', null, { loadText: () => { throw new Error('gone') } })
  assert.deepEqual(await loadTwoPassExcerpts([row(same, 0.4), row(broken, 0.4), row(doc('e', '빈 글', '  '), 0.4)]), [])
  const many = await loadTwoPassExcerpts(Array.from({ length: 9 }, (_, i) => row(doc(`m${i}`, `자료 ${i}`, `본문이 요약보다 길다 ${i} `.repeat(4)), 0.3 + i / 50)))
  assert.deepEqual(many.map(e => e.row.candidate.id), [8, 7, 6, 5, 4, 3].map(i => `ontology:m${i}`), 'the six highest')
})

test('a row with nothing more to show takes no place: the next one is looked at', async () => {
  const facts = Array.from({ length: 6 }, (_, i) => row(doc(`f${i}`, `짧은 사실 ${i}`, `# 짧은 사실 ${i}\n\n설치비 ${i}만 원`, { summary: `설치비 ${i}만 원` }), 0.48))
  const shown = await loadTwoPassExcerpts([...facts, row(QUOTE, 0.4), row(DUE, 0.3)])
  assert.deepEqual(shown.map(e => e.row.candidate.id), [QUOTE.id, DUE.id])
})

test('a text that still holds a technical secret once it is masked is not shown at all, also when the secret comes after the opening', async () => {
  const secrets = [['glpat', 'a1B2'.repeat(6)].join('-'), ['npm', 'a1B2'.repeat(9)].join('_'), `${['aws', 'secret', 'access', 'key'].join('_')} = ${'a1B2'.repeat(10)}`]
  for (const secret of secrets) for (const text of [`서버 설정 메모 ${secret} 끝`, `${'가나다 '.repeat(300)}${secret}`]) {
    assert.deepEqual(await loadTwoPassExcerpts([row(doc('s', '서버 설정', text), 0.4)]), [], secret.slice(0, 6))
  }
  const masked = await loadTwoPassExcerpts([row(doc('p', '계정 메모', `계정 메모에 적힌 비밀번호: ${'q9'.repeat(8)} 그리고 password: ${'z8'.repeat(8)} 입니다`), 0.4)])
  assert.equal(masked.length, 1, 'what the mask covers is shown masked, as before')
  assert.ok(!masked[0].text.includes('q9q9') && !masked[0].text.includes('z8z8'))
})

test('the decision call table counts a second request as context, like the first', () => {
  const kind = name => callKindOf({ questions: [{ name }] })
  assert.deepEqual(['rel_0', 'rel2_0', 'rel3_0', 'release'].map(kind), ['context', 'context', 'other', 'other'])
})

// ---- the second choice on one prepared turn ----
const ask = async ({ candidates = [QUOTE, DUE], says = {}, timeoutMs = 1000, over = {}, second, between, message = '비용 좀 정리해 줘' } = {}) => {
  const requests = []
  const client = { async decide(request) {
    requests.push(request)
    if (requests.length > 1 && second) return second(request)
    return { answers: answerFrom(says)(request), model: 'm', usage: { inputTokens: 5 }, latencyMs: 10 }
  } }
  const options = { message, candidates, client, topicTwoPass: {}, ...over }
  const first = await prepareTurnContext(options)
  const packet = first.extraContext[DECISION_CONTEXT_KEY] ?? null, receipt = structuredClone(first.receipt)
  between?.()
  const out = await refineTurnContext(first, { prepare: prepareTurnContext, options, timeoutMs })
  assert.deepEqual([first.receipt, first.extraContext[DECISION_CONTEXT_KEY] ?? null], [receipt, packet], 'the first result is never written to')
  return { first, packet, receipt, out, requests, items: itemsIn(out.extraContext[DECISION_CONTEXT_KEY]) }
}

test('a record just under the bar is attached and one just over it is left out, once their opening was read', async () => {
  const r = await ask({ says: { rel: { '하늘테크 견적': 0.4, '바다산업 납기': 0.55 }, second: { '하늘테크 견적': 0.9, '바다산업 납기': 0.1 } } })
  assert.deepEqual(itemsIn(r.packet), [DUE.id])
  assert.deepEqual(r.items, [QUOTE.id])
  assert.equal(r.requests.length, 2)
  assert.deepEqual(r.requests[1].questions.map(q => q.name), ['rel2_0', 'rel2_1'])
  const sent = JSON.stringify(r.requests[1].input)
  assert.ok(sent.includes('부가세 별도') && sent.includes('비용 좀 정리해 줘') && !sent.includes('Catalog:'))
  assert.deepEqual({ ...r.out.receipt.twoPass, latencyMs: 0 }, { candidates: 2, updated: 2, latencyMs: 0 })
  assert.equal(r.out.selected[0].probability, 0.9)
  assert.equal(r.out.calibration, r.first.calibration, 'the calibration record keeps what the first choice was')
  assert.deepEqual([...r.out.deliveredKeys.keys()], [QUOTE.id])
})

test('when the questions of the first request no longer apply, its answers are not used again', async () => {
  const stale = await prepareTurnContext({ message: '비용', candidates: [QUOTE], topicTwoPass: {}, client: { decide: async q => ({ answers: answerFrom({ rel: { '하늘테크 견적': 0.4 } })(q), model: 'm', usage: null, latencyMs: 1 }) } })
  const out = await refineTurnContext(stale, { prepare: prepareTurnContext, timeoutMs: 1000, options: { message: '비용', candidates: [QUOTE, DUE], topicTwoPass: {}, client: { decide: async q => ({ answers: answerFrom({ second: { '하늘테크 견적': 0.9 } })(q), model: 'm', usage: null, latencyMs: 1 }) } } })
  assert.equal(out.extraContext, stale.extraContext)
  assert.equal(out.receipt.twoPass.fallback, 'evidence_unavailable')
  assert.ok(!('twoPass' in stale.receipt))
})

test('no record close to the bar: one request, the very same result', async () => {
  const r = await ask({ says: { rel: { '하늘테크 견적': 0.9, '바다산업 납기': 0.05 } } })
  assert.equal(r.requests.length, 1)
  assert.equal(r.out, r.first)
  assert.ok(!('twoPass' in r.out.receipt))
})

test('the second choice agrees, does not answer, fails or is too late to start: the first choice stands', async () => {
  const rel = { '하늘테크 견적': 0.4, '바다산업 납기': 0.55 }
  const cases = {
    agrees: [{ says: { rel, second: { '하늘테크 견적': 0.1, '바다산업 납기': 0.9 } } }, undefined],
    silent: [{ says: { rel }, second: async () => ({ answers: {}, model: 'm', usage: null, latencyMs: 1 }) }, undefined],
    fails: [{ says: { rel }, second: async () => { throw new DecisionError('rate_limited', 'x') } }, 'rate_limited'],
    breaks: [{ says: { rel }, second: async () => { throw new TypeError('x') } }, 'unreachable'],
  }
  for (const [name, [input, fallback]] of Object.entries(cases)) {
    const r = await ask(input)
    assert.equal(r.requests.length, 2, name)
    assert.equal(r.out.extraContext[DECISION_CONTEXT_KEY], r.packet, name)
    assert.equal(r.out.status, 'ready', name)
    assert.equal(r.out.deliveredKeys, r.first.deliveredKeys, `${name}: the receipts of what is sent stay with it`)
    assert.ok(!Object.keys(r.out).includes('deliveredKeys') && !Object.keys(r.out).includes('firstPass'), `${name}: and stay process-local`)
    assert.deepEqual([r.out.receipt.twoPass.updated, r.out.receipt.twoPass.fallback], [0, fallback], name)
  }
  const late = await ask({ says: { rel }, timeoutMs: TWO_PASS_DEFAULTS.minRemainingMs - 1 })
  assert.equal(late.requests.length, 1)
  assert.deepEqual(late.out.receipt, late.receipt)
})

test('cut off by the budget: the first result is given back as it was, and stays so when the cancelled request ends', async () => {
  const options = { message: '비용', candidates: [QUOTE], topicTwoPass: {}, client: { decide: async request => ({ answers: answerFrom({ rel: { '하늘테크 견적': 0.4 } })(request), model: 'm', usage: null, latencyMs: 7 }) } }
  const first = await prepareTurnContext(options), receipt = structuredClone(first.receipt)
  const stop = new AbortController()
  options.client = { decide: request => new Promise((_, reject) => request.signal.addEventListener('abort', () => setTimeout(() => reject(new TypeError('fetch failed')), 15))) }
  setTimeout(() => stop.abort(), 10)
  const out = await refineTurnContext(first, { prepare: prepareTurnContext, options, timeoutMs: 1000, signal: stop.signal })
  assert.equal(out, first)
  assert.deepEqual([first.latencyMs, first.receipt], [7, receipt])
})

test('with the switch off a prepared turn carries nothing to choose again from', async () => {
  const r = await ask({ says: { rel: { '하늘테크 견적': 0.4 } }, over: { topicTwoPass: null } })
  assert.equal(r.requests.length, 1)
  assert.equal(r.out, r.first)
  assert.ok(!('firstPass' in r.first))
})

test('text of a folder file, a place card or a guarded record is never in the second request', async () => {
  const candidates = [QUOTE, { ...doc('x', '폴더 파일', '폴더 안 비밀 본문 '.repeat(8)), id: 'workspace:notes.md' }, { ...doc('y', '자리 카드', '자리 카드 메모 본문 '.repeat(8)), id: 'place:b1' },
    { ...doc('z', '지키는 자료', '지키는 자료 본문 '.repeat(8)), mayRead: () => true }]
  const r = await ask({ candidates, says: { rel: Object.fromEntries(candidates.map(c => [c.title, 0.4])) } })
  const sent = JSON.stringify(r.requests[1])
  assert.equal(r.requests[1].questions.length, 1)
  for (const text of ['폴더 안 비밀 본문', '자리 카드 메모 본문', '지키는 자료 본문']) assert.ok(!sent.includes(text), text)
})

// ---- a private batch: the topic history was in the first request ----
const topicOf = (allowed, authorized = []) => ({ allowed, authorizeDispatch: to => { authorized.push(to); return allowed() }, plan: {
  input: [{ role: 'user', content: '지난 이야기 원문' }], questions: [{ type: 'predicate', name: 'topic_need_0', instructions: 'x' }],
  resolve: () => ({ topic: 'a', parent: null, needs: [], packet: null, routeKind: 'continue', previousTopic: 'a' }) } })

test('with topic history the second choice only adds: it did not see the history, so it takes nothing away and sends none of it', async () => {
  const authorized = []
  const r = await ask({ over: { topic: topicOf(() => true, authorized) }, says: { rel: { '하늘테크 견적': 0.4, '바다산업 납기': 0.55 }, second: { '하늘테크 견적': 0.9, '바다산업 납기': 0.1 } } })
  assert.deepEqual(r.items.sort(), [DUE.id, QUOTE.id])
  assert.ok(!JSON.stringify(r.requests[1]).includes('지난 이야기 원문'))
  assert.equal(r.requests[1].authorizeDispatch('r'), true, 'sent only to the recipient the consent names')
  assert.equal(r.out.privateTopicBatch, true)
})

test('with topic history only what was left out is asked about: chosen rows take no place, and with nothing left out no second request is made', async () => {
  const chosen = Array.from({ length: 6 }, (_, i) => doc(`in${i}`, `고른 자료 ${i}`, `고른 자료 본문 ${i} `.repeat(6)))
  const missed = Array.from({ length: 3 }, (_, i) => doc(`out${i}`, `빠진 자료 ${i}`, `빠진 자료 본문 ${i} `.repeat(6)))
  const rel = Object.fromEntries([...chosen.map((c, i) => [c.title, 0.55 + i / 100]), ...missed.map((c, i) => [c.title, 0.45 + i / 100])])
  const r = await ask({ candidates: [...chosen, ...missed], over: { topic: topicOf(() => true) }, says: { rel, second: { '빠진 자료 1': 0.9 } } })
  const sent = JSON.stringify(r.requests[1].input)
  assert.deepEqual(missed.map(c => sent.includes(c.title)), [true, true, true])
  assert.ok(!sent.includes('고른 자료'))
  assert.deepEqual(r.items.sort(), [...chosen.map(c => c.id), missed[1].id].sort())
  const none = await ask({ candidates: chosen, over: { topic: topicOf(() => true) }, says: { rel } })
  assert.equal(none.requests.length, 1, 'a paid request whose answer could change nothing')
  assert.equal(none.out, none.first)
  const plain = await ask({ candidates: [...chosen, ...missed], says: { rel, second: Object.fromEntries(chosen.map(c => [c.title, 0.9])) } })
  assert.equal(plain.requests[1].questions.length, 6)
  assert.ok(JSON.stringify(plain.requests[1].input).includes('고른 자료'), 'without a history both kinds are judged again')
})

test('consent withdrawn during the second request: nothing it judged is used and the result stays bound to the consent', async () => {
  let live = true
  const r = await ask({ over: { topic: topicOf(() => live) }, says: { rel: { '하늘테크 견적': 0.4, '바다산업 납기': 0.55 } },
    second: async request => { live = false; return { answers: answerFrom({ second: { '하늘테크 견적': 0.9 } })(request), model: 'm', usage: null, latencyMs: 1 } } })
  assert.equal(r.out.extraContext, r.first.extraContext)
  assert.equal(r.out.receipt.twoPass.updated, 0)
  assert.equal(r.out.mayDispatch(), false)
  live = true
  const before = await ask({ over: { topic: topicOf(() => live) }, says: { rel: { '하늘테크 견적': 0.4 } }, between: () => { live = false } })
  assert.equal(before.requests.length, 1, 'withdrawn between the two: nothing is asked any more')
  assert.equal(before.out, before.first)
})

// ---- whole turns: the budget is never exceeded ----
const NEAR = { rel: { '하늘테크 견적': 0.4 }, second: { '하늘테크 견적': 0.9 } }
const slow = ms => ask => (ask.names.some(n => n.startsWith('rel2_')) ? ms : 0)

test('turns: the second choice reaches the engine; switch off, one request as before', async t => {
  for (const switchOn of [true, false]) {
    const w = await topicWorld(t, { switchOn })
    w.items = [{ ...QUOTE }]
    const turn = await w.say('비용 좀 정리해 줘', NEAR)
    assert.equal(w.asks.length, switchOn ? 2 : 1)
    assert.deepEqual(itemsIn(turn.packet), switchOn ? [QUOTE.id] : [])
  }
})

test('turns: a second request that does not answer is cut off at the budget and the first choice is used, never a lost turn', async t => {
  for (const keepLate of [false, true]) {
    const w = await topicWorld(t, { setup: { budgetMs: 900, turnMemory: { mode: () => 'off', keepLate } } })
    w.items = [{ ...QUOTE }, { ...DUE }]
    w.hooks.delay = slow(1200)
    const turn = await w.say('비용 좀 정리해 줘', { rel: { '하늘테크 견적': 0.4, '바다산업 납기': 0.9 } })
    assert.deepEqual(itemsIn(turn.packet), [DUE.id])
    assert.equal(w.asks.length, 2)
    assert.equal(w.asks[1].aborted, true)
    assert.ok(w.asks[1].request.timeoutMs <= 900, 'it was given only what was left')
    assert.ok(w.results.at(-1).tookMs < 1000, `${w.results.at(-1).tookMs} ms`)
    assert.equal(w.result().status, 'ready')
    await new Promise(resolve => setTimeout(resolve, 30)) // the cancelled request has ended by now
    assert.deepEqual({ latencyMs: w.result().latencyMs, receipt: w.result().receipt }, w.results.at(-1).returned, 'what the turn was given is not written to afterwards')
  }
})

test('turns: a first request of ordinary length leaves too little for a second one, so none is sent only to be cut off', async t => {
  const w = await topicWorld(t, { setup: { budgetMs: 1000 } })
  w.items = [{ ...QUOTE }]
  w.hooks.delay = () => 600
  const turn = await w.say('비용 좀 정리해 줘', NEAR)
  assert.equal(w.asks.length, 1)
  assert.equal(turn.packet, null)
  assert.equal(w.result().status, 'empty')
})

test('turns: with topic memory the first choice still goes out bound to its topic when the second request is cut off', async t => {
  const w = await topicWorld(t, { setup: { budgetMs: 900 } })
  w.items = [{ ...QUOTE }, { ...DUE }]
  await w.say('안녕하세요')
  w.enableTopic()
  await w.say('첫 이야기를 시작하자', { rel: { '바다산업 납기': 0.9 } })
  w.hooks.delay = slow(1200)
  const turn = await w.say('다른 회사 이야기인데', { rel: { '하늘테크 견적': 0.4, '바다산업 납기': 0.9 }, route: 'separate' })
  assert.deepEqual(itemsIn(turn.packet), [DUE.id])
  assert.match(turn.packet, /Topic shift/)
  assert.equal(w.topics().length, 2, 'the topic was recorded: the grant of the first request was not cancelled with the second')
})

test('turns: what the screen walk found goes with whichever choice the turn uses', async t => {
  const found = { receipt: { useCase: 'screen' }, extraContext: { screen_note: '화면 자료' } }
  for (const [delay, walk, expected] of [[0, 30, [QUOTE.id]], [0, 5000, [QUOTE.id]], [1200, 30, []]]) {
    const w = await topicWorld(t, { setup: { budgetMs: 900, screenContext: { enabled: () => false } } })
    w.items = [{ ...QUOTE }]
    w.hooks.delay = slow(delay)
    let timer = null, signal = null
    w.chat.startScreenContext = (setup, body, context, given) => { signal = given; return new Promise(resolve => { timer = setTimeout(() => resolve(found), walk) }) }
    await w.say('비용 좀 정리해 줘', NEAR)
    clearTimeout(timer)
    const out = w.result()
    assert.deepEqual(out.selected.map(item => item.id), expected, `${delay}/${walk}`)
    assert.equal(out.extraContext.screen_note, walk === 30 ? '화면 자료' : undefined)
    assert.ok(w.results.at(-1).tookMs < 1000)
    assert.equal(signal.aborted, delay > 0 || walk === 5000, `${delay}/${walk}: the walk ends with the budget, and is left alone before it`)
  }
})

test('the budgets of the turn are the ones of before', () => {
  const runtime = readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
  for (const line of ['export const TURN_CONTEXT_BUDGET_MS = 1200', 'export const PRE_TURN_CAP_MS = 2000']) assert.ok(runtime.includes(line), line)
  assert.match(runtime, /PRE_TURN_COLD_CAP_MS = 2200/)
  const module = readFileSync(new URL('./egdesk-context-two-pass.mjs', import.meta.url), 'utf8')
  assert.ok(!/PRE_TURN|BUDGET_MS/.test(module), 'the second choice has no budget of its own')
})
