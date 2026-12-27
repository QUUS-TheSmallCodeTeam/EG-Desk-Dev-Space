// 일을 시켜 놓고 다른 방에 다녀와도, 기록 없이 시작한 대화에 이어서 말해도 그 대화가 그대로 이어지는지.
// 여기의 가짜 Codex는 실제(0.180.0)만큼 깐깐하다. 앞의 시험들이 이 일을 못 잡은 까닭은 가짜가 더 너그러웠기 때문이다.
//  - 도는 대화를 다시 불러오면(thread/resume) 아직 답을 받지 못한 요청을 같은 id로 다시 보낸다. 답과 한 덩어리로 온다.
//  - 한 요청에는 첫 답만 듣는다. 나중에 온 답은 버린다.
//  - 기록 없는(ephemeral) 대화는 올라가 있어도 다시 불러올 수 없다(-32600).
import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { normalizeToolCeiling } from './egdesk-profile-store.mjs'
import { chatStatelessErrorText } from '../overlay/resources/EGDeskChatState.sys.mjs'

const runTool = { type: 'function', name: 'egdesk_run_command', description: '명령을 실행합니다',
  inputSchema: { type: 'object', additionalProperties: false, required: ['command'], properties: { command: { type: 'string' } } } }
const OFF = ['browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: false, stage: 'stable' }))

function strictCodex() {
  const calls = [], replies = [], threads = new Map(), waiting = new Map()
  let started = 0, turns = 0, adapter = null
  const readOnly = thread => ({ sandbox: thread.sandbox, approvalPolicy: thread.approvalPolicy })
  const load = params => ({ sandbox: params.sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite' }, approvalPolicy: params.approvalPolicy ?? 'on-request' })
  const request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/start') {
      const thread = { id: `thread-${++started}`, ephemeral: params.ephemeral === true, turns: [], ...load(params) }
      threads.set(thread.id, thread)
      return { thread: { id: thread.id, ephemeral: thread.ephemeral }, cwd: '/work', model: 'configured-model', ...readOnly(thread) }
    }
    if (method === 'thread/resume') {
      const thread = threads.get(params.threadId)
      if (!thread || thread.ephemeral) throw Object.assign(new Error(`no rollout found for thread id ${params.threadId}`), { code: -32600 })
      const running = thread.turns.some(turn => turn.status === 'inProgress')
      if (!running) Object.assign(thread, load(params)) // 도는 대화에는 새 설정을 적용하지 않는다
      for (const message of [...waiting.values()]) if (message.params.threadId === thread.id) adapter.serverRequest(message)
      return { thread: { id: thread.id, turns: structuredClone(thread.turns) }, cwd: '/work', ...readOnly(thread) }
    }
    if (method === 'thread/unsubscribe') return { status: threads.has(params.threadId) ? 'unsubscribed' : 'notLoaded' }
    if (method === 'turn/start') {
      const turn = { id: `turn-${++turns}`, status: 'inProgress', items: [], itemsView: 'full' }
      threads.get(params.threadId).turns.push(turn)
      return { turn: { ...turn, items: [] } }
    }
    if (method === 'config/read') return { config: {}, layers: [] }
    if (method === 'experimentalFeature/list') return { data: OFF, nextCursor: null }
    if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
    throw new Error(`Unexpected method: ${method}`)
  }
  const respond = (id, result, error) => {
    replies.push({ id, result, error, heard: waiting.has(id) })
    waiting.delete(id)
  }
  adapter = createCodexEngineAdapter({ request, respond, singleToolMcp: true, bridgePort: 1,
    fetchImpl: async () => { throw new Error('no bridge in this test') } })
  let n = 0
  const ask = (run, method, params) => {
    const message = { id: `rpc-${++n}`, method, params: { threadId: run.conversationId, turnId: run.runId, ...params } }
    waiting.set(message.id, message)
    adapter.serverRequest(message)
    return message.id
  }
  const egdesk = (run, args) => ask(run, 'item/tool/call', { callId: `call-${n + 1}`, tool: 'egdesk', arguments: args })
  // 모델이 받은 답: 그 요청에 처음으로 온 것
  const heard = async id => {
    for (let i = 0; i < 200; i++) { const r = replies.find(x => x.id === id && x.heard); if (r) return r; await new Promise(done => setTimeout(done, 5)) }
    throw new Error(`no answer to ${id}`)
  }
  const finish = async (chat, run) => {
    threads.get(run.conversationId).turns.find(turn => turn.id === run.runId).status = 'completed'
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })
  }
  return { adapter, calls, replies, threads, request, respond, egdesk, ask, heard, finish, sent: method => calls.filter(call => call.method === method) }
}

const settle = () => new Promise(done => setTimeout(done, 25))

function commandDesk(options = {}) {
  const codex = strictCodex(), dispatched = []
  let release
  const done = new Promise(resolve => { release = resolve })
  const chat = new CodexChatRuntime({ request: codex.request, respond: codex.respond, engines: [codex.adapter], verifyFile: async () => null, ...options,
    toolProviders: [{ providerId: 'test-commands', specs: () => [runTool],
      dispatch: async (_run, event) => { dispatched.push(event.arguments.command); if (event.arguments.command === 'build') await done
        return { success: true, contentItems: [{ type: 'inputText', text: `${event.arguments.command}: 됐습니다` }] } } }] })
  codex.adapter.subscribe({ serverRequest: (engineId, message, slot) => { void chat.handleServerRequest(message, engineId, slot) } })
  chat.setConnection(true)
  return { ...codex, chat, dispatched, release }
}

const tokenOf = answer => JSON.parse(answer.result.contentItems[0].text).sessionToken

test('명령이 도는 동안 다른 방에 다녀와도 AI는 그 명령의 결과를 한 번, 그대로 받는다', async t => {
  const d = commandDesk()
  t.after(() => d.adapter.dispose())
  const run = await d.chat.send({ message: '빌드해 줘', profileEnabled: false })
  const sessionToken = tokenOf(await d.heard(d.egdesk(run, {})))
  const build = d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'build' }, sessionToken })
  await settle()
  assert.deepEqual(d.dispatched, ['build'])
  for (let visit = 0; visit < 2; visit++) await d.chat.resume({ conversationId: run.conversationId }) // 다른 방에 갔다가 돌아오면 화면이 부르는 것
  await settle()
  assert.deepEqual(d.replies.filter(r => r.id === build), [], '아직 도는 명령에는 아무 답도 보내지 않는다')
  d.release()
  const answer = await d.heard(build)
  assert.equal(answer.error, undefined, JSON.stringify(answer.error))
  assert.equal(answer.result.success, true)
  assert.match(answer.result.contentItems[0].text, /build: 됐습니다/)
  await settle()
  assert.equal(d.replies.filter(r => r.id === build).length, 1)
  assert.deepEqual(d.dispatched, ['build'], '같은 명령을 다시 돌리지 않는다')
})

test('같은 번호라도 끊겼다 이어진 연결의 요청이면 조용히 넘기지 않고 답한다', async t => {
  const d = commandDesk()
  t.after(() => d.adapter.dispose())
  const run = await d.chat.send({ message: '빌드해 줘', profileEnabled: false })
  const sessionToken = tokenOf(await d.heard(d.egdesk(run, {})))
  const build = d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'build' }, sessionToken })
  await settle()
  // 이 답은 이제 버려진다(respond가 epoch를 본다). 조용히 넘기면 Codex가 끝없이 기다린다.
  d.chat.dynamicRequestProviders.get(build).epoch -= 1
  await d.chat.resume({ conversationId: run.conversationId })
  assert.equal((await d.heard(build)).error.code, -32000)
  d.release()
})

test('다녀온 대화를 다시 불러오다 실패해도 도는 명령과 묻고 있는 허락은 끊기지 않는다', async t => {
  const d = commandDesk()
  t.after(() => d.adapter.dispose())
  const run = await d.chat.send({ message: '빌드해 줘', profileEnabled: false })
  const sessionToken = tokenOf(await d.heard(d.egdesk(run, {})))
  const build = d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'build' }, sessionToken })
  const asked = d.ask(run, 'item/commandExecution/requestApproval', { itemId: 'item-1', command: 'rm report.md', cwd: '/work' })
  await settle()
  const [card] = d.chat.snapshot(run.conversationId).runs.at(-1).pendingApprovals
  d.chat.checkContinuity = async () => { throw new Error('확인하지 못했습니다') } // Codex가 이미 요청을 다시 보낸 뒤의 실패
  await assert.rejects(d.chat.resume({ conversationId: run.conversationId }))
  await settle()
  assert.deepEqual(d.replies.filter(r => [build, asked].includes(r.id)), [])
  d.release()
  assert.equal((await d.heard(build)).result.success, true)
  await d.chat.replyApproval({ approvalId: card.approvalId, conversationId: run.conversationId, runId: run.runId, decision: 'decline' })
  assert.deepEqual((await d.heard(asked)).result, { decision: 'decline' })
})

function webCardDesk(options = {}) {
  const codex = strictCodex(), actions = [], bound = []
  const service = {
    prepare: ({ selectedSources }) => ({ cards: new Map(selectedSources.map(source => [source.sourceRef.viewId,
      { cardId: source.sourceRef.viewId, sourceId: source.id, cardEpoch: source.browserToolIdentity.cardEpoch, permission: source.browserToolPermission }])) }),
    bind: async (_run, prepared) => { bound.push([...prepared.cards.keys()]); return { cards: [...prepared.cards.values()] } },
    dispatch: async (_run, event) => { actions.push(event.tool); return { status: 'postcondition-observed', cardId: 'selected-card', postcondition: { matched: true }, externalEffectVerified: false } },
    cancelRun: async () => [], reset: async () => [],
  }
  const provider = createCodexBrowserToolProvider({ transport: { runs: new Map(), hasClient: id => id === 'selected-ui', bindRun() {}, unbindRun() {}, reset() {} }, service, getOwnerKey: () => 'codex:owner' })
  const chat = new CodexChatRuntime({ request: codex.request, respond: codex.respond, engines: [codex.adapter], verifyFile: async () => null, toolProviders: [provider], getOwnerKey: () => 'codex:owner', ...options })
  codex.adapter.subscribe({ serverRequest: (engineId, message, slot) => { void chat.handleServerRequest(message, engineId, slot) } })
  chat.setConnection(true)
  const card = { id: 'selected-source', kind: 'browser', selectedByUser: true, browserToolPermission: 'interact', sourceRef: { viewId: 'selected-card', uri: 'https://example.test/page' },
    browserToolIdentity: { cardEpoch: 'epoch-1' }, browserToolSelection: { token: 'selected-token', threadId: 'room' } }
  const body = { clientThreadId: 'room', executionPolicy: { mode: 'browserBounded' }, selectedSources: [card], browserTransportId: 'selected-ui', profileEnabled: false }
  return { ...codex, chat, actions, bound, body }
}

test('웹 카드로 일하는 중에 방을 다시 골라도 그 카드의 도구가 처음 받은 token으로 계속 듣는다', async t => {
  const d = webCardDesk()
  t.after(() => d.adapter.dispose())
  const run = await d.chat.send({ ...d.body, message: '이 카드에서 찾아 줘' })
  const sessionToken = tokenOf(await d.heard(d.egdesk(run, {})))
  await d.chat.resume({ conversationId: run.conversationId, clientThreadId: 'room' })
  assert.equal(d.sent('thread/unsubscribe').length, 0, '일하는 대화를 떼지 않는다')
  assert.equal(d.sent('thread/resume').length, 1)
  for (const action of ['egdesk_browser_observe', 'egdesk_browser_close_card']) {
    const answer = await d.heard(d.egdesk(run, { action, args: { cardId: 'selected-card' }, sessionToken }))
    assert.equal(answer.error, undefined, `${action}: ${JSON.stringify(answer.error)}`)
    assert.equal(answer.result.success, true, answer.result.contentItems[0].text)
  }
  assert.deepEqual(d.actions, ['egdesk_browser_observe', 'egdesk_browser_close_card'])
  // 카드의 제한은 그 말 하나의 것이다. 답이 끝난 방을 다시 골라도 떼지 않고, 카드 없는 다음 말 앞에서 떼었다가 제한 없이 다시 불러온다.
  await d.finish(d.chat, run)
  await d.chat.resume({ conversationId: run.conversationId, clientThreadId: 'room' })
  assert.equal(d.sent('thread/unsubscribe').length, 0)
  const { executionPolicy, selectedSources, browserTransportId, ...plain } = d.body
  const next = await d.chat.send({ ...plain, message: '이어서', conversationId: run.conversationId })
  assert.equal(next.executionPolicy, undefined)
  assert.equal(d.sent('thread/unsubscribe').length, 1)
  assert.equal(d.sent('thread/resume').at(-1).params.sandbox, undefined)
})

const agent = (instructions, toolCeiling = null) => ({ binding: { profileId: 'agent-1', revision: 1, hash: 'a'.repeat(64) }, developerInstructions: instructions, model: null, toolCeiling })

test("'기록 없이 시작'한 대화에 이어서 말하고, 다른 방에 다녀와서도 말한다", async t => {
  const d = commandDesk()
  t.after(() => d.adapter.dispose())
  let conversationId, sessionToken
  for (const said of ['첫 말', '둘째 말', '셋째 말']) {
    // 화면은 둘째 말부터 보내기 전에 먼저 다시 불러온다.
    if (conversationId) assert.equal((await d.chat.resume({ conversationId })).conversationId, conversationId)
    const run = await d.chat.send({ message: said, profileEnabled: false, ...(conversationId ? { conversationId } : { stateless: true }) })
    conversationId = run.conversationId
    sessionToken ||= tokenOf(await d.heard(d.egdesk(run, {})))
    const answer = await d.heard(d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'ls' }, sessionToken }))
    assert.equal(answer.result?.success, true, `${said}: ${JSON.stringify(answer)}`)
    await d.finish(d.chat, run)
  }
  assert.equal(d.sent('turn/start').length, 3)
  assert.deepEqual([d.sent('thread/start').length, d.sent('thread/resume').length, d.sent('thread/unsubscribe').length], [1, 0, 0], '떼면 되돌릴 수 없는 대화라 떼지도 다시 부르지도 않는다')
})

test('보내지 않은 까닭을 화면이 우리말로 말한다', () => {
  const text = chatStatelessErrorText('STATELESS_SETTINGS_CHANGED')
  assert.match(text, /기록 없이 시작한 대화/)
  assert.match(text, /되돌리거나 새 대화에서 보내 주세요/)
  assert.doesNotMatch(text, /[A-Z]{3,}_/)
})

test('앱을 다시 켠 뒤에는 기록 없는 대화를 이을 수 없고, Codex가 말한 까닭이 그대로 온다', async t => {
  const d = commandDesk()
  t.after(() => d.adapter.dispose())
  const run = await d.chat.send({ message: '첫 말', profileEnabled: false, stateless: true })
  await d.finish(d.chat, run)
  d.chat.loadedThreads.clear()
  await assert.rejects(d.chat.resume({ conversationId: run.conversationId }), /no rollout found for thread id/)
})

test('기록 없이 시작한 대화에서 도중에 바꾼 Agent 지시문·Agent 한도·컴퓨터 조작은 조용히 넘기지 않고, 보내지 않고 말한다', async t => {
  const changed = error => error.code === 'STATELESS_SETTINGS_CHANGED' && error.httpStatus === 409 && error.definite === true
  let current = agent('존댓말로 답한다')
  const d = commandDesk({ profiles: { runProfile: () => current } })
  t.after(() => d.adapter.dispose())
  const first = await d.chat.send({ message: '첫 말', profileId: 'agent-1', stateless: true })
  await d.finish(d.chat, first)
  const again = body => d.chat.send({ message: '이어서', conversationId: first.conversationId, profileId: 'agent-1', ...body })
  await d.finish(d.chat, await again({}))
  current = agent('반말로 답한다')
  await assert.rejects(again({}), changed)
  await assert.rejects(again({ profileId: undefined, profileEnabled: false }), changed)
  current = agent('존댓말로 답한다', normalizeToolCeiling({ terminal: 'none' }))
  await assert.rejects(again({}), changed)
  current = agent('존댓말로 답한다')
  d.chat.computerControl.policy = 'off'
  await assert.rejects(again({}), changed)
  d.chat.computerControl.policy = 'inherit'
  assert.equal(d.sent('turn/start').length, 2, '거절한 말은 보내지 않았다')
  await again({}) // 되돌리면 이어진다
  assert.equal(d.sent('turn/start').length, 3)

  const web = webCardDesk()
  t.after(() => web.adapter.dispose())
  const { executionPolicy, selectedSources, browserTransportId, ...plain } = web.body
  const talk = await web.chat.send({ ...plain, message: '첫 말', stateless: true })
  await web.finish(web.chat, talk)
  await assert.rejects(web.chat.send({ ...web.body, message: '이 카드에서', conversationId: talk.conversationId }), { code: 'BROWSER_TOOLS_UNAVAILABLE' }) // 웹 카드 없이 시작한 여느 대화와 같은 까닭
  assert.equal(web.sent('turn/start').length, 1)
})

test('기록 없이 웹 카드로 시작한 대화도 이어지고, 말마다 바깥 도구가 꺼져 있는지 다시 본다', async t => {
  const d = webCardDesk()
  t.after(() => d.adapter.dispose())
  const first = await d.chat.send({ ...d.body, message: '이 카드에서', stateless: true })
  await d.finish(d.chat, first)
  await d.chat.resume({ conversationId: first.conversationId, clientThreadId: 'room' })
  const checks = d.sent('mcpServerStatus/list').length
  const second = await d.chat.send({ ...d.body, message: '이어서', conversationId: first.conversationId })
  assert.equal(second.executionPolicy.mode, 'browserBounded')
  assert.ok(d.sent('mcpServerStatus/list').length > checks)
  assert.deepEqual([d.sent('thread/resume').length, d.sent('thread/unsubscribe').length], [0, 0])
})

test('기록 없이 웹 카드로 시작한 대화의 글은 첫 말부터 끝까지 자료를 고르는 판단으로 가지 않고, 고른 카드는 그대로 간다', async t => {
  const before = process.env.EGDESK_DRAFT_CHECK_BROWSER
  process.env.EGDESK_DRAFT_CHECK_BROWSER = 'on'
  t.after(() => { if (before === undefined) delete process.env.EGDESK_DRAFT_CHECK_BROWSER; else process.env.EGDESK_DRAFT_CHECK_BROWSER = before })
  const talk = async stateless => {
    const asked = []
    const d = webCardDesk({ decisionContext: { mode: () => 'on', configured: () => true, collect: async () => [], client: { model: 'syn', decide: async request => {
      asked.push(JSON.stringify(request.input))
      return { answers: Object.fromEntries(request.questions.map(q => [q.name, q.type === 'choice' ? { type: 'choice', choice: q.choices[0].value, confidence: 0.95, probabilities: [{ value: q.choices[0].value, probability: 0.95 }] } : { type: 'predicate', probability: 0.95 }])), model: 'syn', usage: { inputTokens: 1 }, latencyMs: 1 }
    } } } })
    t.after(() => d.adapter.dispose())
    let conversationId = null
    const heard = []
    for (const message of ['이 카드에서 찾아 줘', '이어서 찾아 줘']) {
      const run = await d.chat.send({ ...d.body, message, ...(conversationId ? { conversationId } : stateless ? { stateless: true } : {}) })
      conversationId = run.conversationId
      await d.finish(d.chat, run)
      heard.push(asked.some(text => text.includes(message)))
    }
    return { heard, cards: d.bound }
  }
  const cards = [['selected-card'], ['selected-card']]
  assert.deepEqual(await talk(true), { heard: [false, false], cards })
  assert.deepEqual(await talk(false), { heard: [true, true], cards }, '여느 대화는 전과 같다')
})
