// r1224: Claude로 '기록 없이 시작'한 대화를 열어 두어도 다른 Claude 대화에서 말이 가고, 로그인 확인이 한 번 늦었다고 열어 둔 대화가 끝나지 않는다.
//   - 답이 끝나 쉬고 있는 기록 없는 대화는 '함께 답하는 수'에 들지 않는다. 답하고 있으면 든다
//   - 기록 없는 대화는 따로 넉넉히 열 수 있고, 다 차면 무엇을 하면 되는지 말한다
//   - 로그인 확인이 답을 못 들으면 앞서 알던 로그인을 그대로 두고 곧 다시 확인한다. 정말 로그아웃했거나 계정이 바뀌었을 때만 대화의 연결을 닫는다
// 가짜 Claude와 진짜 연결부, 진짜 로그인 확인.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ADAPTER_DEFAULTS, createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createClaudeEngineStatus } from './claude-engine-auth.mjs'
import { createClaudeProcessBudget } from './egdesk-claude-limits.mjs'
import { CLAUDE_FORK_EPHEMERAL_TEXTS, bridgeErrorDisplayText } from '../overlay/resources/EGDeskChatState.sys.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }
const signedIn = (account = 'a\x40example.com') => ({ installed: true, version: '2.1.332', versionStatus: 'verified', auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account, planType: 'max' } })
const NO_ANSWER = { installed: true, version: null, versionStatus: 'untested', auth: { status: 'unknown', method: null, label: null, account: null, planType: null } }
const SLOW_LOGIN = { ...signedIn(), auth: NO_ANSWER.auth }
const SIGNED_OUT = { ...signedIn(), auth: { ...NO_ANSWER.auth, status: 'signedOut' } }

function desk(t, { snapshot = () => signedIn(), ...options } = {}) {
  const transports = [], events = []
  const adapter = createClaudeEngineAdapter({ snapshot, env: {}, defaultCwd: '/work', forkEphemeral: () => true, resolveExecutable: () => '/fake/claude', setTimer: () => ({}), clearTimer: () => {},
    createTransport: options => {
      const transport = { options, closed: false, async start() {}, sendUserMessage() {}, respondControl: () => true, info: () => ({ init: { billsApiKey: false } }), async interrupt() {}, state() { return this.closed ? 'exited' : 'ready' },
        async close() { if (!this.closed) { this.closed = true; options.onExit() } } }
      transports.push(transport)
      return transport
    }, ...options })
  adapter.subscribe({ notification: (_, message) => events.push(message), serverRequest: () => {}, connection: (_, state) => events.push({ method: 'connection', params: state }) })
  adapter.syncStatus()
  t.after(() => adapter.dispose())
  const say = (threadId, text = '말') => adapter.startTurn({ threadId, input: [{ type: 'text', text, text_elements: [] }] })
  const transportOf = id => transports.findLast(transport => [transport.options.sessionId, transport.options.resume].includes(id))
  const answer = async id => {
    const { options } = transportOf(id)
    options.onMessage({ type: 'assistant', session_id: id, message: { id: `m-${id}-${events.length}`, role: 'assistant', content: [{ type: 'text', text: '네' }] } })
    options.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: id, result: '네' })
    await settle()
  }
  /** 새 대화를 열어 한 번 묻고 답을 받는다. */
  const open = async (ephemeral, { answered = true } = {}) => {
    const { thread } = await adapter.startThread(ephemeral ? { ephemeral: true } : {})
    await say(thread.id)
    if (answered) await answer(thread.id)
    return thread.id
  }
  return { adapter, events, say, answer, open, live: id => transportOf(id)?.closed === false }
}
const busy = error => error.code === 'ENGINE_BUSY' && error.definite === true

test('기록 없이 시작한 Claude 대화를 둘 열어 두어도 다른 Claude 대화에서 말이 가고, 열어 둔 대화도 이어진다', async t => {
  const h = desk(t, { processBudget: createClaudeProcessBudget() })
  const once = [await h.open(true), await h.open(true)]
  const plain = [await h.open(false), await h.open(false), await h.open(false)]
  assert.deepEqual(once.map(h.live), [true, true], '열어 둔 기록 없는 대화는 그대로다')
  assert.deepEqual(plain.map(h.live), [false, true, true], '여느 대화는 전처럼 둘까지 붙잡고 오래 쉰 것부터 놓는다')
  for (const id of once) { await h.say(id, '이어서'); await h.answer(id) }
})

test('함께 답하는 수는 전과 같이 둘이다: 답하고 있는 기록 없는 대화도 그 수에 든다', async t => {
  const h = desk(t, { processBudget: createClaudeProcessBudget() })
  const resting = await h.open(true)
  await h.open(true, { answered: false }); const working = await h.open(false, { answered: false })
  await assert.rejects(h.open(false), busy, '둘이 답하는 중이면 셋째 대화는 기다린다')
  await assert.rejects(h.say(resting), error => busy(error) && /이미 여러 대화를 처리하는 중/.test(bridgeErrorDisplayText(error)), '열어 둔 기록 없는 대화도 마찬가지다')
  await h.answer(working)
  await h.say(resting); await h.answer(resting)
  assert.equal(h.live(resting), true, '기다리라는 답을 받은 대화는 끝나지 않고 이어진다')
})

test('기록 없는 대화를 더 열 수 없으면 무엇을 하면 되는지 말하고, 하나를 끝내면 열린다', async t => {
  const h = desk(t, { processBudget: createClaudeProcessBudget() }), open = []
  assert.ok(CLAUDE_ADAPTER_DEFAULTS.oneTimeLimit > CLAUDE_ADAPTER_DEFAULTS.residentLimit)
  for (let i = 0; i < CLAUDE_ADAPTER_DEFAULTS.oneTimeLimit; i++) open.push(await h.open(true))
  let refused
  await assert.rejects(h.open(true), error => { refused = error; return busy(error) })
  assert.equal(bridgeErrorDisplayText(refused), "'기록 없이 시작'한 Claude 대화가 너무 많이 열려 있습니다. 다 본 대화방을 삭제하면 새로 보낼 수 있습니다.")
  await h.open(false)
  assert.deepEqual(open.map(h.live), open.map(() => true), '여느 대화는 가고, 열어 둔 것은 그대로다')
  await h.adapter.releaseThread(open[0])
  await h.open(true)
})

/** 진짜 로그인 확인과 연결부를 다리 프로그램처럼 잇는다. */
function signIn(t) {
  const h = { answers: [signedIn()], clock: 1_000_000, timers: [], changes: 0 }
  h.status = createClaudeEngineStatus({ getProfileId: () => 'claude-default', now: () => h.clock, setTimer: (fn, ms) => { h.timers.push({ fn, ms }); return {} },
    probe: async () => { h.probes = (h.probes ?? 0) + 1; const next = h.answers.length > 1 ? h.answers.shift() : h.answers[0]; if (next instanceof Error) throw next; return { ...next, checkedAt: h.clock } }, onChange: () => { h.changes++; h.adapter?.syncStatus() } })
  h.check = async () => { h.clock += 61_000; await h.status.refresh(); await settle() }
  h.start = async () => { await h.status.refresh(); Object.assign(h, desk(t, { snapshot: () => h.status.snapshot() })) }
  return h
}

test('로그인 확인이 답을 못 들어도 열어 둔 기록 없는 대화는 끝나지 않고, 답하던 대화도 끊기지 않으며, 곧 다시 확인한다', async t => {
  for (const miss of [SLOW_LOGIN, NO_ANSWER, new Error('spawn failed')]) {
    const h = signIn(t); await h.start()
    const once = await h.open(true), plain = await h.open(false, { answered: false })
    h.answers = [miss, signedIn()]
    await h.check()
    assert.deepEqual([h.status.snapshot().auth.status, h.status.snapshot().version, h.adapter.isReady()], ['signedIn', '2.1.332', true])
    assert.deepEqual([once, plain].map(h.live), [true, true])
    assert.equal(h.events.some(event => event.method === 'connection' && event.params.ready === false), false)
    assert.ok(h.timers.length === 1 && h.timers[0].ms <= 30_000, '기다리지 않고 곧 다시 확인한다')
    const probes = h.probes
    h.timers[0].fn(); await settle()
    assert.equal(h.probes, probes + 1)
    assert.equal(h.timers.length, 1, '답을 들었으면 더 서두르지 않는다')
    await h.answer(plain); await h.say(once); await h.answer(once)
  }
})

test('정말 로그아웃했거나 계정이 바뀌었거나 Claude가 지워졌으면 전처럼 바로 닫는다', async t => {
  for (const change of [SIGNED_OUT, signedIn('b\x40example.com'), { installed: false, version: null, versionStatus: null, auth: null }]) {
    const h = signIn(t); await h.start()
    const once = await h.open(true)
    h.answers = [SLOW_LOGIN, change]
    await h.check()
    assert.equal(h.live(once), true)
    await h.check()
    assert.equal(h.live(once), false)
    assert.equal(h.status.snapshot().auth?.status ?? null, change.auth?.status ?? null)
  }
})

test('처음부터 모르거나 오래도록 한 번도 답을 못 들으면 모른다고 한다', async t => {
  const first = signIn(t); first.answers = [SLOW_LOGIN]
  await first.status.refresh()
  assert.equal(first.status.snapshot().auth.status, 'unknown')
  const h = signIn(t); await h.start()
  h.answers = [SLOW_LOGIN]
  for (let i = 0; i < 12; i++) await h.check()
  assert.equal(h.status.snapshot().auth.status, 'unknown')
  assert.ok(h.timers.every(timer => timer.ms >= 5_000), '바쁜 맥에서 확인을 몰아치지 않는다')
})

test('끝난 까닭의 글은 로그인이 바뀌거나 연결이 끊긴 때도 말한다', () => {
  assert.match(CLAUDE_FORK_EPHEMERAL_TEXTS.ended, /앱을 닫거나 모델·추론 강도를 바꾸면/)
  assert.match(CLAUDE_FORK_EPHEMERAL_TEXTS.ended, /Claude 로그인이 바뀌거나 연결이 끊/)
})
