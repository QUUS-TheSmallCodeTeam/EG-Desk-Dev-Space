import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AUTO_MATCH, askProcedureMatch, candidatesForSite, createAutoMatchRateLimiter, defaultsInDoubt, findProcedure, givenValuesFor, localProcedureMatch } from './egdesk-browser-procedure-match.mjs'

// Which saved procedure does what the person asked for. A fake decision client; no page, no model.
const SITE = 'https://erp.example.test/orders'
const row = (n, name, auto = {}, extra = {}) => ({ id: `proc-${String(n).padStart(12, '0')}`, name, host: 'erp.example.test', stepCount: 2, paramNames: [], updatedAt: n,
  auto: { successRate: null, lastRunAt: null, stale: false, ...auto }, ...extra })
const procedureOf = (r, extra = {}) => ({ id: r.id, name: r.name, start: { url: SITE, host: r.host }, params: [], steps: [{ id: 's1', op: 'fill', target: { label: '검색어' }, value: { param: '검색어' } }, { id: 's2', op: 'click', target: { label: '조회' } }], ...extra })
const candidates = (...names) => names.map((name, i) => { const r = row(i + 1, name); return { ...r, procedure: procedureOf(r) } })
const yes = (name, probability) => ({ type: 'predicate', name, probability })
const pick = (value, confidence, second = 0) => ({ type: 'choice', name: 'procedure_auto_pick', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: 'other', probability: second }] })
const scopeOf = answer => {
  const asks = []
  return { asks, isDecisionCurrent: () => true, authorizeDispatch: () => true, client: { decide: async request => { asks.push(request); const answers = await answer(request); return { answers: Object.fromEntries(answers.map(a => [a.name, a])) } } } }
}
const ask = (scope, list, extra = {}) => askProcedureMatch({ scope, goal: '주문 조회 해줘', quote: '주문 조회 해줘', host: 'erp.example.test', candidates: list, timeoutMs: 4000, ...extra })

test('candidates: this site only, never a stale one, the best eight', () => {
  const rows = [row(1, 'a', { successRate: 50, lastRunAt: 9 }), row(2, 'b', { successRate: 100, lastRunAt: 1 }), row(3, 'c', { successRate: 100, lastRunAt: 5 }), row(4, 'stale', { successRate: 100, stale: true }),
    row(5, 'elsewhere', { successRate: 100 }, { host: 'shop.example.test' }), row(6, 'sub', {}, { host: 'a.erp.example.test' }), row(7, 'new'), row(8, 'newer')]
  assert.deepEqual(candidatesForSite(rows, SITE).map(r => r.name), ['c', 'b', 'a', 'newer', 'new'])
  assert.equal(candidatesForSite(rows, SITE, { stale: true }).some(r => r.name === 'stale'), true)
  const many = Array.from({ length: 12 }, (_, i) => row(i + 1, `p${i + 1}`, { successRate: i * 5, lastRunAt: 1 }))
  assert.deepEqual(candidatesForSite(many, SITE).map(r => r.name), ['p12', 'p11', 'p10', 'p9', 'p8', 'p7', 'p6', 'p5'])
  assert.equal(AUTO_MATCH.candidates, 8)
  for (const url of ['https://claude.ai/new', 'file:///tmp/x', 'about:blank', 'ws://erp.example.test/orders', 'wss://erp.example.test/orders', '', null, 'nonsense']) assert.deepEqual(candidatesForSite([row(1, 'x', {}, { host: 'claude.ai' }), row(2, 'y', {}, { host: '' }), row(3, 'z')], url), [])
  assert.deepEqual(candidatesForSite(null, SITE), [])
})

test('decision: one candidate needs 0.80', async () => {
  const [only] = candidates('주문 조회')
  let scope = scopeOf(() => [yes('procedure_auto_match', 0.80)])
  assert.deepEqual(await ask(scope, [only]), { kind: 'match', candidate: only })
  assert.deepEqual([scope.asks.length, scope.asks[0].questions.length, scope.asks[0].timeoutMs], [1, 1, 3500])
  scope = scopeOf(() => [yes('procedure_auto_match', 0.79)])
  assert.deepEqual(await ask(scope, [only]), { kind: 'none' })
  assert.deepEqual(await ask(scopeOf(() => []), [only]), { kind: 'none' }, 'an answer that says nothing is no yes')
  scope = scopeOf(() => [yes('procedure_auto_match', 1)])
  await ask(scope, [only], { timeoutMs: 900 })
  assert.equal(scope.asks[0].timeoutMs, 900)
})

test('decision: several candidates need the choice, its lead and its own yes', async () => {
  const list = candidates('주문 조회', '주문 취소')
  const answer = (confidence, second, fit, value = 'P1') => scopeOf(() => [pick(value, confidence, second), yes('procedure_auto_fit_1', fit), yes('procedure_auto_fit_2', 0.99)])
  assert.deepEqual(await ask(answer(0.78, 0.2, 0.75), list), { kind: 'match', candidate: list[0] })
  for (const scope of [answer(0.77, 0.1, 0.9), answer(0.78, 0.60, 0.9), answer(0.95, 0, 0.74), answer(0.95, 0, 0.99, 'none')]) assert.deepEqual(await ask(scope, list), { kind: 'none' })
  const scope = answer(0.9, 0, 0.9)
  await ask(scope, list)
  assert.deepEqual(scope.asks[0].questions.map(q => q.name), ['procedure_auto_pick', 'procedure_auto_fit_1', 'procedure_auto_fit_2'])
  assert.deepEqual(scope.asks[0].questions[0].choices.map(c => c.value), ['P1', 'P2', 'none'])
})

test('decision: a failed request is told apart from an answer; a scope that ended gives no match', async () => {
  const [only] = candidates('주문 조회')
  const failing = code => scopeOf(() => { throw Object.assign(new Error('x'), { code }) })
  for (const code of ['timeout', 'unreachable', 'server_error', 'rate_limited']) assert.deepEqual(await ask(failing(code), [only]), { kind: 'failed' })
  assert.deepEqual(await ask(failing('aborted'), [only]), { kind: 'none' })
  const ended = scopeOf(() => [yes('procedure_auto_match', 1)]); ended.isDecisionCurrent = () => false
  assert.deepEqual(await ask(ended, [only]), { kind: 'none' })
  const endedFailing = failing('timeout'); endedFailing.isDecisionCurrent = () => false
  assert.deepEqual(await ask(endedFailing, [only]), { kind: 'none' })
  assert.deepEqual(await ask({ client: null }, [only]), { kind: 'none' })
})

test('the same host by another scheme or port is another site, for a start and for a shorter way; the eight are counted after that', async () => {
  const find = (url, rows, more = {}) => {
    const all = rows.map(({ start, ...r }) => ({ row: r, procedure: procedureOf(r, { start: { url: start, host: r.host }, steps: [{ id: 's1', op: 'click', target: { label: '조회' } }] }) }))
    return findProcedure({ procedures: { listWithAuto: () => all.map(item => item.row), get: id => all.find(item => item.row.id === id)?.procedure ?? null }, observe: async () => ({ url }), offline: true, goal: '주문 조회 해줘', quote: '주문 조회 해줘', ...more })
  }
  const secure = { ...row(1, '주문 조회'), start: SITE }, open = { ...row(2, '주문 조회'), start: SITE.replace('https:', 'http:') }
  assert.equal((await find('https://erp.example.test/home', [secure])).procedure.id, secure.id)
  assert.equal((await find('https://ERP.example.test:443/home', [secure])).procedure.id, secure.id)
  for (const url of ['http://erp.example.test/orders', 'ws://erp.example.test/orders', 'https://erp.example.test:8443/orders', 'https://erp.example.test./orders']) assert.deepEqual(Object.values(await find(url, [secure])).filter(Boolean), [], url)
  assert.deepEqual([(await find('https://erp.example.test/', [secure, open])).procedure?.id, (await find('http://erp.example.test/', [secure, open])).procedure?.id], [secure.id, open.id], 'the other one is no second choice either')
  const stale = { ...row(1, '주문 조회', { stale: true }), start: SITE }
  assert.deepEqual([(await find('https://erp.example.test/', [stale])).sameGoalId, (await find('http://erp.example.test/', [stale])).sameGoalId], [stale.id, null])
  const better = Array.from({ length: 9 }, (_, i) => ({ ...row(i + 10, `다른 일 ${i}`, { successRate: 100 }), start: SITE.replace('https:', 'http:') }))
  assert.equal((await find('https://erp.example.test/', [...better, secure])).procedure.id, secure.id)
  const ahead = better.slice(0, 8).map(r => ({ ...r, start: SITE }))
  assert.deepEqual([(await find('https://erp.example.test/', ahead.slice(1).concat(secure))).procedure?.id, (await find('https://erp.example.test/', [...ahead, secure])).procedure], [secure.id, undefined], 'eight, no more')
})

test('what leaves: the words of the request, the host, names and kinds of steps; no value, no address, no secret', async () => {
  const key = ['sk', 'ant', 'api03', 'A1b2C3d4'.repeat(6)].join('-')
  const r = row(1, '배송지 변경', {}, { paramNames: ['받는 분', '비밀번호'] })
  const candidate = { ...r, procedure: procedureOf(r, { start: { url: 'https://erp.example.test/orders/7788?token=abcd', host: r.host, title: '주문 관리 화면' },
    params: [{ name: '받는 분', default: '이하늘', sensitive: false }, { name: '비밀번호', default: null, sensitive: true }],
    steps: [{ id: 's1', op: 'fill', target: { label: '페이지에서 온 글자', href: 'https://erp.example.test/private' }, value: { text: '고정 값' }, expect: { kind: 'visible-text', value: '저장했습니다' } }] }) }
  const scope = scopeOf(() => [yes('procedure_auto_match', 0.9)])
  await ask(scope, [candidate], { quote: `배송지 바꿔줘 ${key}`, goal: `배송지 바꿔줘 ${key}` })
  const sent = JSON.stringify([scope.asks[0].input, scope.asks[0].questions])
  for (const word of ['이하늘', '7788', 'token', 'abcd', '주문 관리 화면', '페이지에서 온 글자', 'private', '고정 값', '저장했습니다', key]) assert.equal(sent.includes(word), false, word)
  for (const word of ['배송지 변경', 'erp.example.test', '받는 분', '비밀번호', 'fill']) assert.equal(sent.includes(word), true, word)
})

test('without the model: only a name that is plainly the request, and clearly ahead of the next one', () => {
  const list = candidates('주문 조회', '배송지 변경')
  const name = (text, of = list) => localProcedureMatch(text, of)?.name ?? null
  assert.equal(name('주문 조회 해줘'), '주문 조회')
  assert.equal(name('주문조회 실행해 주세요'), '주문 조회')
  assert.equal(name('이번 달 주문 조회 해줘'), '주문 조회')
  assert.equal(name('조회를 주문으로 해줘'), '주문 조회', 'the same words in another order')
  assert.equal(name('배송지를 변경해줘'), '배송지 변경')
  assert.equal(name('환율 알려줘'), null)
  assert.equal(name('주문 조회', candidates('주문 조회', '주문 조회')), null, 'two of the same name: no guess')
  assert.equal(name('주문 조회 엑셀', candidates('주문 조회', '주문 조회 엑셀')), null, 'two that both fit: no guess')
  assert.equal(name('주문 조회 결과를 엑셀로 내려받아 팀장님 메일로 보내줘'), null, 'the request asks for more than the procedure does')
  for (const no of ['주문 조회 하지 마', '주문 조회 말고 다른 거', '주문 조회 취소', '주문 조회 절차가 뭐였지?', '주문 조회는 어떻게 해?', "don't run 주문 조회"]) assert.equal(name(no), null, no)
  assert.equal(name('주문 취소 해줘', candidates('주문 취소')), '주문 취소', 'the word is the name of the task itself')
  assert.equal(name('', list), null)
  assert.equal(localProcedureMatch('주문 조회', []), null)
})

test('values: a given value must have its own field, and a saved one is not used where the person may have said another', () => {
  const p = procedureOf(row(1, '배송지 변경'), { params: [{ name: '받는 분', default: '이하늘', sensitive: false }, { name: '비밀번호', default: null, sensitive: true }],
    steps: [{ id: 's1', op: 'fill', target: { label: '받는 분' }, value: { param: '받는 분' } }, { id: 's2', op: 'fill', target: { label: '비밀번호' }, value: { param: '비밀번호' }, person: true }] })
  assert.deepEqual(givenValuesFor(p, { ' 받는  분': '이바다' }), { '받는 분': '이바다' })
  assert.deepEqual(givenValuesFor(p, {}), {})
  assert.equal(givenValuesFor(p, { 주소: '제주' }), null)
  assert.equal(givenValuesFor(p, { 비밀번호: 'x' }), null, 'a person step takes no value from here')
  assert.deepEqual(defaultsInDoubt(p, {}, '배송지 변경해줘'), [])
  assert.deepEqual(defaultsInDoubt(p, {}, '받는 분 배송지 변경해 주세요'), [], 'the field named, no value')
  assert.deepEqual(defaultsInDoubt(p, {}, '배송지를 이바다로 변경해줘'), ['받는 분'])
  assert.deepEqual(defaultsInDoubt(p, { '받는 분': '이바다' }, '배송지를 이바다로 변경해줘'), [])
})

test('rate: six in a minute for one conversation, others apart, and nothing kept of a quiet one', () => {
  let now = 0
  const limiter = createAutoMatchRateLimiter({ now: () => now })
  assert.deepEqual(Array.from({ length: 7 }, () => limiter.take('t1')), [true, true, true, true, true, true, false])
  assert.equal(limiter.take('t2'), true)
  now = 59_999; assert.equal(limiter.take('t1'), false)
  now = 60_000; assert.equal(limiter.take('t1'), true)
  now = 200_000; limiter.take('t3')
  assert.equal(limiter.size, 1)
})
