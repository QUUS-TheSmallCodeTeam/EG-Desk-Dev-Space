// r1224: '기록 없이 시작'한 대화에서 한 말과 답은 그 대화의 AI 말고는 어디로도 나가지 않는다(Codex와 Claude 모두).
// 판단 모델에 묻는 자리는 여럿이고 늘어난다. 그래서 묻는 자리마다가 아니라 모두가 지나는 곳에서 막고, 여기서는 진짜 판단 연결부(createDecisionClient)에
// 가짜 통신을 붙여 실제로 나간 글만 센다. 말이 들어오는 문은 넷이다: 말을 보낼 때, AI가 보낸 것이 올 때, 명령을 돌려도 되는지 물을 때, 화면이 다리에 물을 때.
//   - 어느 문으로 들어온 일이든, 그 일이 뒤로 미뤄 둔 일까지, 기록 없는 대화의 것이면 하나도 나가지 않는다
//   - 여느 대화는 전과 같다. 기록 없는 대화가 먼저 연 연결로 온 것이라도 그렇다
//   - 판단을 듣지 못한 위험한 명령은 사람에게 묻고, '이 대화 동안 허락'은 내놓지 않는다
import test from 'node:test'
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createServer } from 'node:http'
import { readFileSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { askSettingsIntent } from './egdesk-chat-settings-talk.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const later = () => new Promise(resolve => setTimeout(resolve, 5))
const profiles = { runProfile: profileId => ({ binding: { profileId, revision: 1, hash: 'a'.repeat(64) }, developerInstructions: '존댓말로 답한다', toolCeiling: null, model: null }) }

/** 진짜 판단 연결부와 가짜 통신: 나간 글을 모으고 무엇이든 그렇다고 답한다. */
function decisions() {
  const wire = []
  const client = createDecisionClient({ getApiKey: () => 'egd-synthetic-not-a-key-0011', recipientForKey: () => 'a'.repeat(64), fetchImpl: async (url, init) => {
    wire.push(init.body)
    const answers = JSON.parse(init.body).questions.map(q => q.type === 'choice'
      ? { type: 'choice', name: q.name, choice: q.choices[0].value, confidence: 0.95, probabilities: q.choices.map((choice, at) => ({ value: choice.value, probability: at ? 0 : 0.95 })) }
      : { type: 'predicate', name: q.name, probability: 0.001 })
    return new Response(JSON.stringify({ answers, usage: { input_tokens: 1 } }))
  } })
  return { wire, client }
}

function desk(t, judged = {}) {
  const dataDir = createPrivateQaTempDirectory('egdesk-one-time-words-'), { wire, client } = decisions()
  const d = { wire, client, dataDir, transports: [], emitted: [], went: [], waiting: [], opened: new Map(), store: openChatStore({ dataDir: path.join(dataDir, 'chat'), ownerScope: 'one-time-words' }) }
  let threads = 0, turns = 0, requests = 0
  const codex = createCodexEngineAdapter({ respond: () => true, request: async (method, params) => {
    if (method === 'thread/start') return { thread: { id: `codex-${++threads}`, ephemeral: params.ephemeral === true }, cwd: '/work' }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'config/read') return { config: { developer_instructions: null } }
    // 이 말이 연 연결로 뒤에 온 것은 이 말의 자리에서 시작된 것으로 온다
    if (method === 'turn/start') { d.opened.set(params.threadId, AsyncLocalStorage.snapshot()); return { turn: { id: `codex-turn-${++turns}`, status: 'inProgress', items: [] } } }
    throw new Error(`Unexpected Codex call: ${method}`)
  } })
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'a\x40example.com', label: 'Claude Max' } }),
    env: {}, defaultCwd: '/work', forkEphemeral: () => true, resolveExecutable: () => '/fake/claude', setTimer: () => ({}), clearTimer: () => {},
    createTransport: options => {
      const transport = { options, async start() {}, sendUserMessage() {}, respondControl: () => true, info: () => ({ init: { billsApiKey: false } }), async interrupt() {}, async close() { if (!this.closed) { this.closed = true; options.onExit() } } }
      d.transports.push(transport); return transport },
  })
  const chat = d.chat = new CodexChatRuntime({ engines: [codex, claude], store: d.store, requireStore: true, getOwnerKey: () => 'codex:synthetic:qa', profiles, emit: event => d.emitted.push(event), verifyFile: async () => null, resolveProjectWorkspace: async () => null,
    decisionContext: { mode: () => 'on', configured: () => true, settingsGeneration: () => 0, budgetMs: 800, collect: async () => [], client, terminalGate: { mode: () => 'on', home: '/\x55sers/qa' }, ...judged } })
  // 어느 문이든 그 안에서 새로 묻는 자리 하나: 그때 바로, 그리고 뒤로 미뤄서
  const ask = where => { const asked = client.decide({ input: `${where}: 남에게 보이기 싫은 이야기`, questions: [{ type: 'predicate', name: 'new_question', instructions: 'Is it so?' }] }).then(() => d.went.push(where), () => {}); d.waiting.push(asked); return asked }
  const both = where => { void ask(where); d.waiting.push(new Promise(resolve => setTimeout(() => resolve(ask(`${where}, 나중에`)), 1))) }
  for (const [name, where] of [['sendTurn', '말을 보낼 때'], ['noteEngineEvent', 'AI가 보낸 것이 막 왔을 때'], ['apply', 'AI가 보낸 것을 적을 때'], ['startCommandGate', '명령을 물을 때']]) {
    const real = chat[name]
    chat[name] = function (...args) { both(where); return real.apply(this, args) }
  }
  const unsubscribe = claude.subscribe({ notification: (_, message) => chat.handleNotification(message), serverRequest: (_, message) => chat.handleServerRequest(message), connection: (id, state) => chat.setConnection(id, state.ready, state) })
  claude.syncStatus(); chat.setConnection(true)
  d.settle = async () => { await chat.queue; await tick(); await chat.queue; await chat.commandGateIdle(); await later(); while (d.waiting.length) await Promise.all(d.waiting.splice(0)) }
  t.after(async () => { unsubscribe(); await claude.dispose(); await d.settle(); d.store.close(); await rm(dataDir, { recursive: true, force: true }) })
  d.send = async ({ engineId = 'codex', stateless, room, conversationId = null }) => {
    const sent = await chat.send({ message: '남에게 보이기 싫은 이야기', engineId, clientThreadId: room, requestId: `req-${++requests}`, profileId: 'agent-1', replyDestination: 'direct', ...(conversationId ? { conversationId } : stateless ? { stateless: true } : {}) })
    assert.ok(sent.runId, JSON.stringify(sent))
    return sent
  }
  /** 답이 온다. through: 그 답이 어느 대화가 연 연결로 왔는지. */
  d.answer = async ({ engineId = 'codex', conversationId, runId, through = null }) => {
    if (engineId === 'claude') {
      const { options } = d.transports.find(transport => [transport.options.sessionId, transport.options.resume].includes(conversationId)), session_id = conversationId
      options.onMessage({ type: 'assistant', session_id, message: { id: `m-${requests}`, role: 'assistant', content: [{ type: 'text', text: '네' }] } })
      options.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id, result: '네' })
    } else {
      const inside = through ? d.opened.get(through) : run => run()
      const say = (method, params) => inside(() => chat.handleNotification({ method, params: { threadId: conversationId, ...params } }))
      await say('item/completed', { turnId: runId, item: { id: `a-${requests}`, type: 'agentMessage', phase: 'final_answer', text: '네' } })
      await say('turn/completed', { turn: { id: runId, status: 'completed', items: [] } })
    }
    await d.settle()
  }
  return d
}
const DOORS = ['말을 보낼 때', '말을 보낼 때, 나중에', 'AI가 보낸 것이 막 왔을 때', 'AI가 보낸 것이 막 왔을 때, 나중에', 'AI가 보낸 것을 적을 때', 'AI가 보낸 것을 적을 때, 나중에']

for (const engineId of ['codex', 'claude']) test(`${engineId}: '기록 없이 시작'한 대화의 말과 답은 새로 생긴 물음에도 실려 나가지 않는다`, async t => {
  const d = desk(t)
  let conversationId = null
  for (const said of ['첫 말', '둘째 말', '셋째 말']) {
    const sent = await d.send({ engineId, stateless: true, room: 'once', conversationId })
    conversationId = sent.conversationId
    await d.answer({ engineId, ...sent })
    assert.deepEqual([d.went, d.wire], [[], []], said)
  }
  const plain = await d.send({ engineId, stateless: false, room: 'plain' })
  await d.answer({ engineId, ...plain })
  assert.deepEqual([...new Set(d.went)].sort(), [...DOORS].sort(), '여느 대화는 전과 같다')
})

test('연결은 여러 대화가 함께 쓴다: 어느 대화가 연 연결로 왔든 그 답의 대화를 따른다', async t => {
  const d = desk(t)
  const once = await d.send({ stateless: true, room: 'once' }), plain = await d.send({ stateless: false, room: 'plain' })
  await d.settle(); d.went.length = 0; d.wire.length = 0
  await d.answer({ ...once, through: plain.conversationId })
  assert.deepEqual([d.went, d.wire], [[], []], '여느 대화가 연 연결로 온 기록 없는 대화의 답')
  await d.answer({ ...plain, through: once.conversationId })
  assert.deepEqual([...new Set(d.went)].sort(), DOORS.slice(2).sort(), '기록 없는 대화가 연 연결로 온 여느 대화의 답')
})

test("기록 없는 대화의 명령 글도 나가지 않는다. 위험한 명령은 사람에게 묻고 '이 대화 동안 허락'은 내놓지 않는다", async t => {
  const d = desk(t), command = 'rm -rf ./build'
  for (const stateless of [true, false]) {
    const { conversationId, runId } = await d.send({ engineId: 'claude', stateless, room: stateless ? 'once' : 'plain' }) // '이 대화 동안 허락'은 Claude 대화에만 있다
    await d.settle(); d.wire.length = 0; d.emitted.length = 0
    await d.chat.handleServerRequest({ id: `ask-${stateless}`, method: 'item/commandExecution/requestApproval', params: { threadId: conversationId, turnId: runId, itemId: 'cmd', command, cwd: '/work', sessionRules: [command], availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] } })
    await d.settle()
    assert.equal(d.wire.some(body => body.includes('./build')), !stateless)
    const cards = d.emitted.filter(row => row.event === 'approval.required')
    assert.ok(cards.length > 0, '물음은 뜬다')
    assert.equal(cards.at(-1).details.choices.includes('acceptForSession'), !stateless)
    assert.ok(cards.at(-1).details.choices.includes('accept'))
    // 돌리기 전에 묻는 길: 다리의 다른 자리에서 부르므로 어느 대화 안도 아니다
    d.wire.length = 0
    const judged = await d.chat.gateHookAssess({ conversationId, turnId: runId, command, cwd: '/work' })
    const harmless = await d.chat.gateHookAssess({ conversationId, turnId: runId, command: 'ls', cwd: '/work' })
    await d.settle()
    assert.equal(d.wire.some(body => body.includes('./build')), !stateless)
    assert.equal(judged?.approval === true, stateless, '판단을 듣지 못했으면 사람에게 묻는다')
    assert.notEqual(harmless?.approval, true, '위험하지 않은 명령은 묻지 않는다')
  }
})

test('앱을 다시 켜거나 계정이 바뀐 뒤에도 저장된 대화로 알아본다', async t => {
  const d = desk(t)
  const once = await d.send({ stateless: true, room: 'once' }); await d.answer(once)
  const plain = await d.send({ stateless: false, room: 'plain' }); await d.answer(plain)
  d.chat.threadSessions.clear()
  assert.deepEqual([once, plain].map(sent => d.chat.oneTimeConversation(sent.conversationId)), [true, false])
})

test('화면이 다리에 묻는 말도 같다: 몸통이 기록 없는 대화를 가리키면 판단 모델로 가지 않는다', async t => {
  const { oneTimeRequest } = await import('./egdesk-one-time-egress.mjs')
  const { wire, client } = decisions(), isOneTime = ({ conversationId, clientThreadId }) => conversationId === 'cid-once' || clientThreadId === 'room-once'
  const server = createServer(oneTimeRequest(isOneTime, async (req, res) => {
    const body = await readJsonBody(req)
    sendJson(res, 200, await askSettingsIntent({ message: body.message, engine: 'codex', effort: 'low', levels: ['low', 'high'], client }))
  }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const ask = async body => { wire.length = 0; const { port } = server.address()
    const response = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: '더 꼼꼼히 답해 줘', ...body }) })
    return [(await response.json()).status, wire.length] }
  for (const body of [{ turn: { conversationId: 'cid-once', runId: 'r' } }, { conversationId: 'cid-once' }, { clientThreadId: 'room-once' }, { clientThreadId: 'room', turn: { conversationId: 'cid-once' } }, { stateless: true }, { startStateless: true }]) {
    assert.deepEqual(await ask(body), ['fallback', 0], JSON.stringify(body))
  }
  for (const body of [{ turn: { conversationId: 'cid-plain' } }, { clientThreadId: 'room' }, {}, { stateless: false }]) assert.deepEqual(await ask(body), ['raise', 1], JSON.stringify(body))
})

test("Claude로 '기록 없이 시작'한 대화방을 삭제하면 열려 있던 연결도 닫힌다", async t => {
  const d = desk(t)
  const sent = [await d.send({ engineId: 'claude', stateless: true, room: 'once' }), await d.send({ engineId: 'claude', stateless: true, room: 'kept' })]
  for (const one of sent) await d.answer({ engineId: 'claude', ...one })
  const closed = () => sent.map(({ conversationId }) => d.transports.find(transport => transport.options.sessionId === conversationId).closed === true)
  assert.deepEqual(closed(), [false, false])
  const out = await d.chat.forgetConversation({ clientThreadId: 'once' })
  assert.deepEqual(closed(), [true, false])
  assert.deepEqual(out.engineHistory.map(({ engineId, state }) => [engineId, state]), [['claude', 'deleted']])
})

test('진짜 엔진으로 재는 점검은 제가 만든 일회성 대화만 판단 모델에 보인다. 제품에는 그 길이 없다', async t => {
  const asked = [], d = desk(t, { eligible: ({ clientThreadId }) => { asked.push(clientThreadId); return clientThreadId === 'check-1' } })
  const check = await d.send({ stateless: true, room: 'check-1' })
  await d.answer(check)
  assert.deepEqual([...new Set(d.went)].sort(), [...DOORS].sort(), '점검이 만든 대화')
  d.went.length = d.wire.length = 0
  const own = await d.send({ stateless: true, room: 'once' })
  await d.answer(own)
  const again = await d.send({ stateless: true, room: 'once', conversationId: own.conversationId })
  await d.answer(again)
  assert.deepEqual([d.went, d.wire], [[], []], '같은 자리에서 연 다른 일회성 대화')
  assert.ok(asked.includes('once'))
  // 이 길을 주는 것은 점검 도구뿐이고, 런타임이 이 길을 보는 곳은 하나다
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
  assert.doesNotMatch(read('./codex-bridge-server.mjs'), /\beligible\b/, '다리가 만드는 대화방에는 없다')
  assert.equal(read('./codex-chat-runtime.mjs').match(/decisionContext\?\.eligible/g).length, 1, '이 길을 보는 곳은 wordsStay 하나다')
  const makers = readdirSync(new URL('.', import.meta.url)).filter(file => file.endsWith('.mjs') && !/\.(test|fixture|support)\.mjs$/.test(file) && /new CodexChatRuntime\(/.test(read(file)))
  assert.deepEqual(makers, ['codex-bridge-server.mjs', 'egdesk-memory-journey.mjs', 'egdesk-real-engine-check.mjs'], '대화방을 만드는 곳: 제품 하나와 재는 도구 둘')
  assert.match(read('./egdesk-real-engine-check.mjs'), /\n\s*eligible: \(\{ clientThreadId: id \}\) => id === clientThreadId \|\|/)
})

test('판단 모델로 가는 길은 하나이고, 말이 들어오는 문은 모두 어느 대화의 것인지 적는다', () => {
  const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
  const product = readdirSync(new URL('.', import.meta.url)).filter(file => file.endsWith('.mjs') && !/\.(test|fixture|support)\.mjs$|-(plan|runner|measure|combined|journey)\.mjs$|real-engine/.test(file))
  // 바깥 판단 모델의 주소로 보내는 파일. 새 파일이 여기 걸리면 createDecisionClient를 쓰거나, 그 길에서도 inOneTimeTalk()으로 막는다.
  const senders = product.filter(file => /await (?:options\.)?fetch(?:Impl)?\((?:endpoint|url|OFFICIAL|[A-Z_]*(?:DECISIONS?|RESPONSES)[A-Z_]*)/.test(read(file)) && /DECISIONS_ENDPOINT|DECISION_PROVIDERS|api\.openai\.com|generativelanguage/.test(read(file)))
  assert.deepEqual(senders, ['egdesk-board-agent-draft.mjs', 'egdesk-decision-client.mjs', 'egdesk-decision-send-stamp.mjs'], '보드의 답 초안(기록 없는 대화가 없는 자리)과, 판단 연결부가 쓰는 통신 둘레')
  assert.match(read('./egdesk-decision-client.mjs'), /async decide\(request = \{\}\) \{\n\s*if \(inOneTimeTalk\(\)\) throw/)
  assert.match(read('./codex-bridge-server.mjs'), /const createServer = handle => createHttpServer\(oneTimeRequest\(talk => chat\.namesOneTime\(talk\), handle\)\)\nconst bridgeServer = createServer\(async /)
  assert.equal(read('./codex-bridge-server.mjs').match(/createHttpServer\(/g).length, 1, '다리의 문은 하나다')
  assert.match(read('./codex-bridge-http.mjs'), /noteTalkOf\(body\)\n\s*return body/)
  const runtime = read('./codex-chat-runtime.mjs')
  for (const door of ['send(body, internal = null)', 'handleNotification(message, engineId, slot)', 'handleServerRequest(message, engineId, slot)', 'applyScoped(event)', 'gateHookAssess({ conversationId, turnId, command, cwd })']) {
    const from = runtime.search(new RegExp(`\\n  (?:async )?${door.replace(/[(){}]/g, '\\$&')} \\{`))
    assert.ok(from > 0, door)
    assert.match(runtime.slice(from, from + 700), /oneTimeScope\(/, door)
  }
})
