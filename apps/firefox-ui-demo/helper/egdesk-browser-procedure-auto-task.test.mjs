import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { createProcedureTools } from './egdesk-browser-procedure-tools.mjs'
import { createBrowserTaskTool } from './egdesk-browser-task-tool.mjs'
import { browserStepFor } from './egdesk-browser-task-turn.mjs'
import { taskStepEvent } from './egdesk-browser-task.mjs'
import { createPageToolsWiring } from './egdesk-page-tools-wiring.mjs'

// egdesk_browser_task with a saved procedure first (EGDESK_BROWSER_PROCEDURE_AUTO). The real store, service, runner and tool; a page double, a fake decision client and a fake loop.
const O = 'https://erp.example.test'
const ON = { EGDESK_BROWSER_PROCEDURES: 'on', EGDESK_BROWSER_PROCEDURE_AUTO: 'on' }
const parse = response => JSON.parse(response.contentItems[0].text)
const button = (ref, label, extra = {}) => ({ ref, label, role: 'button', tag: 'button', ...extra })
const field = (ref, label, extra = {}) => ({ ref, label, role: 'textbox', tag: 'input', value: '', displayValueSafe: true, ...extra })
const click = (n, label, extra = {}) => ({ id: `s${n}`, op: 'click', target: { label, role: 'button' }, expect: { kind: 'changed' }, ...extra })
const ORDERS = () => ({ name: '주문 조회', start: { url: `${O}/orders` }, params: [], steps: [click(1, '기간'), click(2, '이번 달'), click(3, '조회')] })
const all = [button('b1', '기간'), button('b2', '이번 달'), button('b3', '조회')]
const coded = (code, extra = {}) => Object.assign(new Error('synthetic'), { code, ...extra })

async function desk(t, { elements = all, url = `${O}/orders`, answer = () => 1, loop = () => ({ outcome: 'done', steps: [] }), off = false, auto = () => true, message = '주문 조회 해줘', refuse = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egd-auto-task-'))
  const store = openWorkflowStore({ directory: path.join(root, 'store') })
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }) })
  const w = { url, revision: 1, elements, calls: [], asks: [], loops: [], events: [], acts: [], touched: [], off, message, store }
  let clock = 1000
  w.service = createProcedureService({ store, now: () => ++clock, auto: () => true, journal: { run: (_thread, _card, runId) => w.acts.filter(act => act.runId === runId) } })
  w.host = new Proxy(w.service, { get(target, key) { w.touched.push(key); return target[key] } })
  w.run = { runId: 'r1', answerId: 'a1', requestId: 'm1', conversationId: 'c1', clientThreadId: 't1', status: 'inProgress', browserBinding: { cards: [{ cardId: 'card', permission: 'interact' }] } }
  w.callTool = async (name, args) => {
    w.calls.push([name, args])
    const refusal = refuse?.(name, args, w)
    if (refusal) throw refusal
    if (name === 'egdesk_browser_observe') return { observationId: `o${w.calls.length}`, snapshot: { url: w.url, title: '주문 관리', revision: w.revision, interactiveElements: w.elements } }
    if (name === 'egdesk_browser_wait') return {}
    if (name === 'egdesk_browser_navigate') { w.url = args.url; return { status: 'ok' } }
    w.acts.push({ at: Date.now(), runId: 'r1', tool: name, expectedTarget: args.expectedTarget, pageUrl: w.url, pageTitle: '주문 관리', displaySafe: true, ...(args.text ? { text: args.text } : {}) })
    return { status: 'ok' }
  }
  const client = { decide: async request => {
    w.asks.push(request)
    const answers = {}
    for (const q of request.questions) {
      const said = answer(q, request)
      if (said instanceof Error) throw said
      answers[q.name] = q.type === 'choice' ? { type: 'choice', name: q.name, choice: said, confidence: 0.95, probabilities: [{ value: said, probability: 0.95 }] } : { type: 'predicate', name: q.name, probability: said }
    }
    return { answers }
  } }
  w.scope = () => ({ client: w.off ? null : client, callTool: (...args) => w.callTool(...args), isDecisionCurrent: () => !w.off, authorizeDispatch: () => true })
  w.browser = { directEntryEnabled: () => !w.off, reflexScope: () => w.scope(), runDirectTask: async (_run, args) => { w.loops.push(args); return loop(args, w) } }
  w.tool = createBrowserTaskTool({ browser: w.browser, messageOf: () => w.message, onStep: (_run, event) => w.events.push(event), procedures: () => w.host, procedureAuto: auto })
  w.ask = (args = {}) => w.tool.handle(w.run, { callId: 'call', arguments: { goal: w.message, ...args } }).then(parse)
  w.pressed = () => w.calls.filter(([name]) => name === 'egdesk_browser_click').map(([, args]) => args.expectedTarget.label)
  w.steps = () => w.events.filter(event => !['activity', 'end'].includes(event.op))
  return w
}
const activity = w => w.events.filter(event => event.op === 'activity').map(event => event.phase)
// what the loop does on the page: the same guarded tools, the same journal
const loopPresses = (...labels) => async (args, w) => {
  for (const [i, label] of labels.entries()) {
    await w.callTool('egdesk_browser_click', { expectedTarget: { ref: `l${i}`, role: 'button', tag: 'button', label } })
    args.onStep({ step: i + 1, action: 'egdesk_browser_click', ok: true, stepMs: 5, op: 'press', target: label })
  }
  args.onPage({ title: '주문 결과', host: 'erp.example.test' })
  return { outcome: 'done', steps: labels.map((_, i) => ({ step: i + 1 })) }
}
// the model that knows the request but none of the page's controls
const onlyTheMatch = q => (q.type === 'choice' ? q.choices.at(-1).value : q.name === 'procedure_auto_match' ? 1 : 0)

test('switch off: the procedures are never looked at, and the answer, the frames and the calls are the same as without them', async t => {
  const loop = loopPresses('조회')
  const a = await desk(t, { auto: () => false, loop }), b = await desk(t, { loop })
  a.service.save(ORDERS())
  b.tool = createBrowserTaskTool({ browser: b.browser, messageOf: () => b.message, onStep: (_run, event) => b.events.push(event) })
  const same = body => { const { elapsedMs, taskId, ...rest } = body; return rest }
  const first = await a.ask(), second = await b.ask()
  assert.deepEqual(a.touched, [])
  assert.deepEqual(same(first), same(second))
  assert.deepEqual(a.calls, b.calls)
  assert.deepEqual([a.asks.length, a.loops.length], [0, 1])
  const plain = events => events.map(({ taskId, ms, ...rest }) => rest)
  assert.deepEqual(plain(a.events), plain(b.events))
  assert.equal(a.store.procedureAuto.list().length, 0)
  a.off = true
  assert.equal((await a.ask()).code, 'decision_unavailable')
  assert.deepEqual(a.touched, [])
})

test('a request that is a saved procedure of this site runs it, once asked, without the loop', async t => {
  const w = await desk(t)
  const { procedure } = w.service.save(ORDERS())
  const out = await w.ask()
  assert.deepEqual([out.status, out.via, out.procedureId, out.procedureName, out.done], ['done', 'procedure', procedure.id, '주문 조회', ['s1', 's2', 's3']])
  assert.deepEqual(w.pressed(), ['기간', '이번 달', '조회'])
  assert.deepEqual([w.asks.length, w.loops.length], [1, 0])
  assert.match(out.forYouOnly, /Do not call a tool to confirm/)
  assert.deepEqual(out.steps.map(step => [step.op, step.target, step.ok]), [['press', '기간', true], ['press', '이번 달', true], ['press', '조회', true]])
  assert.deepEqual(out.page, { title: '주문 관리', host: 'erp.example.test' })
  const meta = w.service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.runCount, meta.successCount, meta.suggestion], [1, 1, null])
})

test('frames: one activity, one end; only the steps of the procedure say so, through to the screen', async t => {
  const w = await desk(t)
  const { procedure } = w.service.save({ ...ORDERS(), name: `주문 조회 ${'가'.repeat(60)}` })
  await w.ask()
  assert.deepEqual(activity(w), ['start', 'stop'])
  assert.deepEqual(w.events.filter(e => e.op === 'end').map(e => [e.status, 'via' in e]), [['done', false]])
  assert.deepEqual(w.steps().map(e => [e.seq, e.via, e.procedureId]), [1, 2, 3].map(seq => [seq, 'procedure', procedure.id]))
  assert.equal(new Set(w.events.map(e => e.taskId)).size, 1)
  const shown = browserStepFor(w.steps()[0], { clientThreadId: 't1' })
  assert.deepEqual([shown.via, shown.procedureId, shown.procedureName], ['procedure', procedure.id, procedure.name])

  const task = { taskId: 'bt_1', cardId: 'card' }, info = { action: 'egdesk_browser_click', ok: true, op: 'press', target: '조회', stepMs: 5 }
  const plain = taskStepEvent(task, info, { seq: 1 })
  assert.deepEqual(Object.keys(plain), ['taskId', 'cardId', 'seq', 'op', 'target', 'valueName', 'ok', 'ms', 'by'])
  assert.deepEqual(browserStepFor(plain, { clientThreadId: 't1' }), { clientThreadId: 't1', taskId: 'bt_1', seq: 1, op: 'click', cardId: 'card', target: '조회', ok: true, ms: 5, by: 'decision' })
  for (const bad of [{ via: 'procedure', procedureId: 'proc-1' }, { via: 'other', procedureId: procedure.id }, { procedureId: procedure.id, procedureName: 'x' }]) assert.deepEqual(taskStepEvent(task, { ...info, ...bad }, { seq: 1 }), plain)
  const key = ['sk', 'ant', 'api03', 'A1b2C3d4'.repeat(6)].join('-')
  const secret = taskStepEvent(task, { ...info, via: 'procedure', procedureId: procedure.id, procedureName: key }, { seq: 1 })
  assert.doesNotMatch(JSON.stringify(browserStepFor(secret, { clientThreadId: 't1' })), /A1b2C3d4/)
  const cut = taskStepEvent(task, { ...info, via: 'procedure', procedureId: procedure.id, procedureName: `${'가'.repeat(66)} ${key}` }, { seq: 1 })
  assert.doesNotMatch(JSON.stringify(cut), /sk-/, 'a key the length limit would cut in two is seen before the cut')
})

test('another site, a stale one, or an unrelated request: the loop as ever, and nothing is counted', async t => {
  const other = await desk(t, { url: 'https://shop.example.test/orders', loop: loopPresses() })
  other.service.save(ORDERS())
  assert.deepEqual([(await other.ask()).status, other.asks.length, other.loops.length, other.pressed()], ['done', 0, 1, []])

  const stale = await desk(t, { loop: loopPresses() })
  const { procedure } = stale.service.save(ORDERS())
  for (let i = 0; i < 2; i++) stale.service.recordRun({ id: procedure.id, status: 'cannot_proceed', stepId: 's1', code: 'target_not_found', done: [] })
  assert.deepEqual([(await stale.ask()).via, stale.asks.length, stale.loops.length], [undefined, 0, 1])

  const none = await desk(t, { answer: () => 0.1, loop: loopPresses() })
  const kept = none.service.save(ORDERS()).procedure
  assert.equal((await none.ask()).via, undefined)
  assert.deepEqual([none.asks.length, none.loops.length, none.pressed()], [1, 1, []], 'the model said no: its name alone does not start it')
  assert.equal(none.service.getAutoMeta(kept.id).runCount, 0)

  const empty = await desk(t, { loop: loopPresses() })
  await empty.ask()
  assert.deepEqual([empty.calls.length, empty.asks.length], [0, 0], 'no saved procedure: not even a look at the page')
})

test('a model that does not answer: the plain name is enough, anything less goes to the loop', async t => {
  const timeout = () => coded('timeout')
  const w = await desk(t, { answer: timeout })
  w.service.save(ORDERS())
  assert.deepEqual([(await w.ask()).via, w.loops.length], ['procedure', 0])
  const vague = await desk(t, { answer: timeout, message: '이번 달에 뭐 팔렸는지 보여줘', loop: loopPresses() })
  vague.service.save(ORDERS())
  assert.deepEqual([(await vague.ask()).via, vague.loops.length], [undefined, 1])
})

test('the decision model off: the person\'s own words and one plain name run it; everything else is as before', async t => {
  const w = await desk(t, { off: true })
  const { procedure } = w.service.save(ORDERS())
  const out = await w.ask()
  assert.deepEqual([out.status, out.procedureId, w.asks.length, w.loops.length], ['done', procedure.id, 0, 0])
  const before = w.calls.length
  assert.deepEqual([(await w.ask({ goal: '주문 조회' })).code, w.calls.length], ['decision_unavailable', before], 'a goal the person did not say cannot be checked')
  w.message = '환율 알려줘'
  assert.equal((await w.ask()).code, 'decision_unavailable')
  assert.deepEqual(activity(w), ['start', 'stop'], 'nothing found: no work was shown')
  w.message = '주문 조회 해줘'
  w.elements = [button('b1', '기간')]
  const failed = await w.ask()
  assert.deepEqual([failed.status, failed.code, w.loops.length], ['cannot', 'decision_unavailable', 0])
  assert.equal(w.service.getAutoMeta(procedure.id).failCount, 1)
})

test('rate: from the seventh request in a minute the loop starts at once', async t => {
  const w = await desk(t, { answer: () => 0.1, loop: loopPresses() })
  w.service.save(ORDERS())
  for (let i = 0; i < 8; i++) await w.ask()
  assert.deepEqual([w.asks.length, w.loops.length], [6, 8])
})

test('a step the person confirms: it stops before it, does not fall back, and says how to go on', async t => {
  for (const confirm of ['submit', 'payment', 'delete']) {
    const w = await desk(t)
    const raw = ORDERS(); raw.steps[2].confirm = confirm
    const { procedure } = w.service.save(raw)
    const out = await w.ask()
    assert.deepEqual([out.status, out.code, out.via, out.procedureId, out.stepId, out.confirm, out.done, out.cardId], ['human_step', 'confirm_needed', 'procedure', procedure.id, 's3', confirm, ['s1', 's2'], 'card'])
    assert.match(out.forYouOnly, /egdesk_browser_procedure_run/)
    assert.deepEqual([w.pressed(), w.loops.length], [['기간', '이번 달'], 0])
    const meta = w.service.getAutoMeta(procedure.id)
    assert.deepEqual([meta.runCount, meta.failCount, meta.stepStreaks], [0, 0, {}])
    assert.deepEqual(w.events.filter(e => e.op === 'end').map(e => [e.status, e.code]), [['human_step', 'confirm_needed']])
    assert.equal(parse(await w.tool.handle(w.run, { callId: 'next', arguments: {} })).code, 'TASK_GOAL_REQUIRED', 'going on without a goal does not hand the press to the loop')
    assert.equal(w.loops.length, 0)
  }
})

test('however a saved procedure stopped for somebody, a call without a goal does not go on through the loop', async t => {
  const stops = {
    'a value to ask for': [{ elements: [field('f1', '메모'), button('b1', '결제하기')], raw: { params: [{ name: '메모', default: null, sensitive: false }], steps: [{ id: 's1', op: 'fill', target: { label: '메모', role: 'textbox' }, value: { param: '메모' } }, click(2, '결제하기', { confirm: 'payment' })] },
      answer: q => (q.type === 'choice' ? q.choices.at(-1).value : 1) }, ['needs_value', undefined], /egdesk_browser_procedure_run with values/],
    'signing in': [{ elements: [button('b1', '로그인')], raw: { steps: [click(1, '로그인')] } }, ['human_step', 'person_only_controls'], /has ended/],
    'a step kept for the person': [{ raw: { steps: [click(1, '기간'), click(2, '조회', { person: true })] } }, ['human_step', 'person_only_controls'], /has ended/],
    'the person took the Card': [{ refuse: name => name === 'egdesk_browser_click' && coded('BROWSER_OBSERVATION_STALE', { staleBy: 'user-hold' }) }, ['human_step', 'person_only_controls'], /has ended/],
    'a hidden page': [{ refuse: name => name === 'egdesk_browser_click' && coded('BROWSER_CARD_OPAQUE') }, ['cannot', 'BROWSER_CARD_OPAQUE'], /has ended/],
    'a permission that ended': [{ refuse: name => name === 'egdesk_browser_click' && coded('BROWSER_LEASE_LOST') }, ['cannot', 'BROWSER_LEASE_LOST'], /has ended/],
  }
  for (const [about, [{ raw = {}, ...options }, expected, note]] of Object.entries(stops)) {
    const w = await desk(t, options)
    w.service.save({ ...ORDERS(), ...raw })
    const out = await w.ask()
    assert.deepEqual([out.status, out.code, out.via], [...expected, 'procedure'], about)
    assert.match(out.forYouOnly, note, about)
    const calls = w.calls.length
    for (const args of [{}, { values: { 메모: '급함' } }, { guidance: { choose: 'o1' } }]) assert.equal(parse(await w.tool.handle(w.run, { callId: 'next', arguments: args })).code, 'TASK_GOAL_REQUIRED', about)
    assert.deepEqual([w.loops.length, w.calls.length, w.tool.store.active('t1')], [0, calls, null], about)
  }
})

test('a step only the person does: it stops there and never falls back', async t => {
  const secret = await desk(t, { elements: [field('f1', '비밀번호', { displayValueSafe: false }), ...all] })
  const p = secret.service.save({ ...ORDERS(), params: [{ name: '비밀번호', default: null, sensitive: true }],
    steps: [click(1, '기간'), { id: 's2', op: 'fill', target: { label: '비밀번호', role: 'textbox' }, value: { param: '비밀번호' }, person: true }] }).procedure
  const out = await secret.ask()
  assert.deepEqual([out.status, out.code, out.stepId, secret.loops.length], ['human_step', 'person_only_controls', 's2', 0])
  assert.equal(secret.service.getAutoMeta(p.id).failCount, 0)

  const signIn = await desk(t, { elements: [button('b1', '로그인')] })
  const q = signIn.service.save({ ...ORDERS(), steps: [click(1, '로그인')] }).procedure
  assert.deepEqual([(await signIn.ask()).status, signIn.pressed(), signIn.loops.length, signIn.service.getAutoMeta(q.id).failCount], ['human_step', [], 0, 0])

  const held = await desk(t, { refuse: (name, _args, w) => name === 'egdesk_browser_click' && w.acts.length === 1 && coded('BROWSER_OBSERVATION_STALE', { staleBy: 'user-hold' }) })
  const r = held.service.save(ORDERS()).procedure
  const stopped = await held.ask()
  assert.deepEqual([stopped.status, stopped.staleBy, held.loops.length, held.service.getAutoMeta(r.id).failCount], ['human_step', 'user-hold', 0, 0])
})

test('a permission that ended, a hidden page or a stopped task: no fallback, and not the procedure\'s failure', async t => {
  for (const code of ['BROWSER_INTERACTION_NOT_GRANTED', 'BROWSER_CARD_OPAQUE', 'BROWSER_OWNER_CHANGED', 'BROWSER_BINDING_STALE', 'BROWSER_CALL_LIMIT']) {
    const w = await desk(t, { refuse: name => name === 'egdesk_browser_click' && coded(code) })
    const { procedure } = w.service.save(ORDERS())
    const out = await w.ask()
    assert.deepEqual([out.status, out.code, w.loops.length, w.service.getAutoMeta(procedure.id).failCount], ['cannot', code, 0, 0])
  }
  const revoked = await desk(t, { refuse: (name, _args, w) => { if (name === 'egdesk_browser_click' && w.acts.length === 1) w.run.browserBinding.cards[0].permission = 'observe'; return null } })
  const { procedure } = revoked.service.save(ORDERS())
  assert.deepEqual([(await revoked.ask()).code, revoked.loops.length, revoked.service.getAutoMeta(procedure.id).failCount], ['BROWSER_INTERACTION_NOT_GRANTED', 0, 0])

  const cancelled = await desk(t, { refuse: (name, _args, w) => { if (name === 'egdesk_browser_click') w.tool.store.active('t1').status = 'cancelled'; return null } })
  const own = cancelled.service.save(ORDERS()).procedure
  assert.deepEqual([(await cancelled.ask()).code, cancelled.pressed().length, cancelled.loops.length, cancelled.service.getAutoMeta(own.id).failCount], ['aborted', 1, 0, 0])
})

test('the page changed: the loop quietly goes on with the same task, twice in a row marks it, and a shorter way becomes a suggestion', async t => {
  const w = await desk(t, { elements: [button('b1', '기간'), button('b9', '주문 찾기')], answer: onlyTheMatch, loop: loopPresses('주문 찾기') })
  const { procedure } = w.service.save(ORDERS())
  const before = JSON.stringify(w.service.get(procedure.id))
  const out = await w.ask()
  assert.deepEqual([out.status, out.via, w.loops.length], ['done', undefined, 1])
  assert.deepEqual(activity(w), ['start', 'stop'])
  assert.deepEqual(w.events.filter(e => e.op === 'end').map(e => e.status), ['done'])
  assert.deepEqual(w.steps().map(e => [e.seq, e.target, e.via]), [[1, '기간', 'procedure'], [2, '주문 찾기', undefined]])
  assert.equal('procedureId' in w.steps()[1], false)
  assert.equal(new Set(w.events.map(e => e.taskId)).size, 1)
  assert.match(w.loops[0].userContext.join('\n'), /기간/, 'the loop knows what was already pressed')
  let meta = w.service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.failCount, meta.stepStreaks.s2.lastFailCode], [false, 1, 'target_not_found'])
  assert.deepEqual([meta.suggestion.reason, meta.suggestion.draft.steps.map(step => step.target.label)], ['fewer_steps', ['기간', '주문 찾기']])
  assert.equal(JSON.stringify(w.service.get(procedure.id)), before, 'the saved procedure itself is not changed')
  w.acts.length = 0
  await w.ask()
  meta = w.service.getAutoMeta(procedure.id)
  assert.deepEqual([meta.stale, meta.staleSteps], [true, ['s2']])
  w.acts.length = 0
  await w.ask()
  assert.deepEqual([w.service.getAutoMeta(procedure.id).failCount, w.loops.length], [2, 3], 'a stale one is not tried again on its own')
})

test('no suggestion from a loop that did not finish, or from a later call that saw only the rest of the work', async t => {
  const w = await desk(t, { elements: [button('b1', '기간')], answer: onlyTheMatch, loop: () => ({ outcome: 'needs_free_text', field: '[F1] 검색어', label: '검색어', steps: [] }) })
  const { procedure } = w.service.save(ORDERS())
  assert.equal((await w.ask()).status, 'needs_value')
  assert.equal(w.service.getAutoMeta(procedure.id).suggestion, null)
  w.browser.runDirectTask = async () => ({ outcome: 'done', steps: [] })
  assert.equal(parse(await w.tool.handle(w.run, { callId: 'next', arguments: { values: { 검색어: '하늘' } } })).status, 'done')
  assert.equal(w.service.getAutoMeta(procedure.id).suggestion, null)
})

test('elsewhere on the same site: it opens its own first page when its first control is not here', async t => {
  const w = await desk(t, { url: `${O}/home`, elements: [] })
  const callTool = w.callTool
  w.callTool = async (name, args) => { const out = await callTool(name, args); if (name === 'egdesk_browser_navigate') w.elements = all; return out }
  const { procedure } = w.service.save(ORDERS())
  const out = await w.ask()
  assert.deepEqual([out.status, w.pressed(), w.url, w.service.getAutoMeta(procedure.id).successCount], ['done', ['기간', '이번 달', '조회'], `${O}/orders`, 1])
})

test('elsewhere on the same site: a procedure that begins with a scroll begins on its own page too; one that begins by opening a page does that', async t => {
  const start = async (first, options = {}) => {
    const w = await desk(t, { url: `${O}/invoices`, elements: [button('b3', '조회')], ...options })
    w.service.save({ ...ORDERS(), steps: [{ id: 's1', ...first }, click(2, '조회')] })
    const out = await w.ask()
    return [out.status, w.calls.filter(([name]) => name === 'egdesk_browser_navigate').map(([, args]) => args.url), w.pressed()]
  }
  assert.deepEqual(await start({ op: 'scroll', direction: 'down' }), ['done', [`${O}/orders`], ['조회']])
  assert.deepEqual(await start({ op: 'navigate', url: `${O}/orders/list` }), ['done', [`${O}/orders/list`], ['조회']])
  assert.deepEqual(await start({ op: 'click', target: { label: '조회', role: 'button' } }), ['done', [], ['조회', '조회']], 'its first control is here')
})

test('a page of the same host over a plain connection: nothing of a procedure saved over a secure one is typed or pressed there', async t => {
  const plain = `${O.replace('https:', 'http:')}/orders`
  const w = await desk(t, { url: plain, loop: loopPresses() })
  const { procedure } = w.service.save(ORDERS())
  assert.deepEqual([(await w.ask()).via, w.asks.length, w.loops.length, w.pressed()], [undefined, 0, 1, []])
  // by hand with the switch on: it goes to its own address first; with the switch off as before
  const run = env => createProcedureTools({ procedures: w.host, browser: w.browser, env }).handle(w.run, { callId: 'p', tool: 'egdesk_browser_procedure_run', arguments: { procedureId: procedure.id } }).then(parse)
  const moves = () => w.calls.filter(([name]) => name === 'egdesk_browser_navigate').map(([, args]) => args.url)
  assert.deepEqual([(await run({ EGDESK_BROWSER_PROCEDURES: 'on' })).status, moves()], ['done', []])
  assert.deepEqual([(await run(ON)).status, moves()], ['done', [`${O}/orders`]])
  // the page moved between the choice and the start
  const moved = await desk(t)
  moved.service.save(ORDERS())
  const callTool = moved.callTool
  let looks = 0
  moved.callTool = async (name, args) => { if (name === 'egdesk_browser_observe' && ++looks === 2) moved.url = plain; return callTool(name, args) }
  assert.deepEqual([(await moved.ask()).via, moved.calls.find(([name]) => name !== 'egdesk_browser_observe')[1].url], ['procedure', `${O}/orders`])
})

test('values: what the person said goes in, a saved one stays only where they said none, and an unknown one leaves it to the loop', async t => {
  const FORM = () => ({ name: '배송지 변경', start: { url: `${O}/orders` }, params: [{ name: '받는 분', default: '이하늘', sensitive: false }],
    steps: [{ id: 's1', op: 'fill', target: { label: '받는 분', role: 'textbox' }, value: { param: '받는 분' } }] })
  const spanOrNone = q => (q.type === 'choice' ? (q.choices.find(c => c.value === '이바다') ?? q.choices.at(-1)).value : 1)
  const make = async (message, answer = spanOrNone) => {
    const w = await desk(t, { message, elements: [field('f1', '받는 분')], answer, loop: loopPresses() })
    w.saved = w.service.save(FORM()).procedure
    w.typed = () => w.calls.filter(([name]) => name === 'egdesk_browser_fill').map(([, args]) => args.text)
    return w
  }
  const plain = await make('배송지 변경해줘')
  assert.deepEqual([(await plain.ask()).status, plain.typed(), plain.asks.length], ['done', ['이하늘'], 1])
  const given = await make('배송지 변경해줘')
  assert.deepEqual([(await given.ask({ values: { '받는 분': '김들' } })).status, given.typed()], ['done', ['김들']])
  const said = await make('배송지를 이바다로 변경해줘')
  assert.deepEqual([(await said.ask()).status, said.typed()], ['done', ['이바다']])
  const unknown = await make('배송지 변경해줘')
  assert.deepEqual([(await unknown.ask({ values: { 주소: '제주' } })).via, unknown.typed(), unknown.loops.length], [undefined, [], 1])
  const failed = await make('배송지를 이바다로 변경해줘', q => (q.type === 'choice' ? coded('server_error') : 1))
  assert.deepEqual([(await failed.ask()).via, failed.typed(), failed.loops.length], [undefined, [], 1], 'it cannot be told: the saved name is not typed in its place')

  const blank = await make('배송지 변경해줘', q => (q.type === 'choice' ? q.choices.at(-1).value : 1))
  blank.service.update(blank.saved.id, { ...FORM(), params: [{ name: '받는 분', default: null, sensitive: false }] })
  const asked = await blank.ask()
  assert.deepEqual([asked.status, asked.ask, asked.procedureId, blank.typed(), blank.loops.length], ['needs_value', { field: '받는 분', kind: 'text' }, blank.saved.id, [], 0])
  assert.equal(blank.service.getAutoMeta(blank.saved.id).runCount, 0)
})

test('continuing a task does not start a procedure', async t => {
  const w = await desk(t, { answer: q => (q.type === 'choice' ? q.choices.at(-1).value : 0.1), loop: () => ({ outcome: 'needs_free_text', steps: [] }) })
  w.service.save(ORDERS())
  await w.ask()
  const asks = w.asks.length
  await w.tool.handle(w.run, { callId: 'next', arguments: { values: { 검색어: '하늘' } } })
  assert.deepEqual([w.asks.length, w.pressed()], [asks, []])
})

test('run by hand: counted with the switch on, and a success takes the stale mark away', async t => {
  const w = await desk(t)
  const { procedure } = w.service.save(ORDERS())
  const run = (env, args = {}) => createProcedureTools({ procedures: w.host, browser: w.browser, env, onStep: (_run, event) => w.events.push(event) })
    .handle(w.run, { callId: 'p', tool: 'egdesk_browser_procedure_run', arguments: { procedureId: procedure.id, ...args } }).then(parse)
  w.off = true
  await run({ EGDESK_BROWSER_PROCEDURES: 'on' })
  assert.deepEqual([w.touched.includes('recordRun'), w.service.getAutoMeta(procedure.id).runCount], [false, 0])
  for (let i = 0; i < 2; i++) w.service.recordRun({ id: procedure.id, status: 'cannot_proceed', stepId: 's1', code: 'target_not_found', done: [] })
  assert.equal(w.service.getAutoMeta(procedure.id).stale, true)
  assert.equal((await run(ON)).status, 'done')
  assert.deepEqual([w.service.getAutoMeta(procedure.id).stale, w.service.getAutoMeta(procedure.id).successCount], [false, 1])
  const times = () => JSON.parse(w.store.procedureAuto.get(procedure.id).json).recentDurationsMs.length
  const kept = times()
  assert.equal((await run(ON, { fromStep: 's3' })).status, 'done')
  assert.deepEqual([w.service.getAutoMeta(procedure.id).successCount, times()], [2, kept], 'a continued run counts, its part time does not')
  assert.equal(w.steps().some(event => 'via' in event), false, 'only a run the desk chose itself is marked')
})

test('wiring: the switch reaches the task tool, together with the procedures switch only', async t => {
  const w = await desk(t)
  const { procedure } = w.service.save(ORDERS())
  const provider = { runDirectTask: w.browser.runDirectTask, reflexScope: w.browser.reflexScope, directEntryEnabled: () => true, dispatch: async () => ({}) }
  const call = async env => {
    const chat = { browserToolProvider: () => provider, browserTaskMessage: () => w.message }
    const [tools] = createPageToolsWiring({ env: { EGDESK_PAGE_TOOLS: 'on', EGDESK_BROWSER_TASK_TOOL: 'on', ...env }, getChat: () => chat, procedures: () => w.host }).toolProviders
    return parse(await tools.dispatch(w.run, { callId: 'call', tool: 'egdesk_browser_task', arguments: { goal: w.message } }))
  }
  assert.equal((await call(ON)).procedureId, procedure.id)
  w.touched.length = 0
  for (const env of [{}, { EGDESK_BROWSER_PROCEDURES: 'on' }, { EGDESK_BROWSER_PROCEDURE_AUTO: 'on' }]) assert.equal((await call(env)).via, undefined)
  assert.equal(w.touched.includes('listWithAuto'), false)
})
