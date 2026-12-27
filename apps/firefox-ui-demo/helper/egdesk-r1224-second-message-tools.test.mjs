// 이어서 보낸 말에서도 EG-Desk의 도구가 듣는지. 화면은 보낼 때마다 profileEnabled를 함께 보내고, 그러면 대화를 놓았다가 다시 불러온다.
// 그때 `egdesk` 도구 뒤의 목록도 다시 이어져야 한다(thread/resume은 dynamicTools를 받지 않으므로 Codex가 알려 주지 않는다).
import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { CODEX_TOOL_OUTPUT_LIMIT_BYTES, createCodexSingleToolController } from './egdesk-engine-single-mcp.mjs'
import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS } from './egdesk-claude-limits.mjs'
import { CONTEXT_TOOL_SPECS } from './egdesk-context-runtime.mjs'
import { BROWSER_TOOL_SPECS } from './egdesk-browser-tool-runtime.mjs'
import { PAGE_TOOL_SPECS } from './egdesk-page-tools.mjs'
import { BROWSER_TASK_TOOL_SPEC } from './egdesk-browser-task-tool.mjs'
import { PROCEDURE_TOOL_SPECS } from './egdesk-browser-procedure-tools.mjs'

const runTool = { type: 'function', name: 'egdesk_run_command', description: '명령을 실행합니다',
  inputSchema: { type: 'object', additionalProperties: false, required: ['command'], properties: { command: { type: 'string' } } } }

function desk() {
  const calls = [], replies = [], dispatched = [], tools = [runTool]
  let threads = 0, turns = 0
  const request = async (method, params) => {
    calls.push({ method, params })
    if (method === 'thread/start') return { thread: { id: `thread-${++threads}` }, cwd: '/work' }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: '/work' }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'turn/start') return { turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] } }
    if (method === 'config/read') return { config: {}, layers: [] }
    if (method === 'experimentalFeature/list') return { data: [], nextCursor: null }
    if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
    throw new Error(`Unexpected method: ${method}`)
  }
  const respond = (rpcId, result, error) => replies.push({ rpcId, result, error })
  const adapter = createCodexEngineAdapter({ request, respond, singleToolMcp: true, bridgePort: 1,
    fetchImpl: async () => { throw new Error('no bridge in this test') } })
  const chat = new CodexChatRuntime({ request, respond, engines: [adapter], verifyFile: async () => null,
    toolProviders: [{ providerId: 'test-commands', specs: () => [...tools],
      dispatch: async (_run, event) => { dispatched.push({ tool: event.tool, args: event.arguments }); return { success: true, contentItems: [{ type: 'inputText', text: '됐습니다' }] } } }] })
  adapter.subscribe({ serverRequest: (engineId, message, slot) => { void chat.handleServerRequest(message, engineId, slot) } })
  chat.setConnection(true)
  let n = 0
  const answerTo = async id => {
    for (let i = 0; i < 200; i++) { const r = replies.find(x => x.rpcId === id); if (r) return r; await new Promise(done => setTimeout(done, 5)) }
    throw new Error(`no answer to ${id}`)
  }
  const egdesk = async (run, args) => {
    const id = `rpc-${++n}`
    adapter.serverRequest({ id, method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: `call-${n}`, tool: 'egdesk', arguments: args } })
    return answerTo(id)
  }
  const finish = run => chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })
  return { chat, adapter, calls, replies, dispatched, tools, egdesk, finish }
}

test('이어서 보낸 말에서도 egdesk 도구가 듣고, 목록이 같으면 처음 받은 token을 그대로 쓴다', async t => {
  const d = desk()
  t.after(() => d.adapter.dispose())
  let conversationId, sessionToken
  for (const said of ['첫 말', '둘째 말', '셋째 말']) {
    const run = await d.chat.send({ message: said, profileEnabled: false, ...(conversationId ? { conversationId } : {}) })
    conversationId = run.conversationId
    if (!sessionToken) {
      const guide = await d.egdesk(run, {})
      assert.equal(guide.error, undefined, JSON.stringify(guide.error))
      const body = JSON.parse(guide.result.contentItems[0].text)
      assert.deepEqual(body.actions.map(a => a.action), ['egdesk_run_command'])
      sessionToken = body.sessionToken
    }
    const ran = await d.egdesk(run, { action: 'egdesk_run_command', args: { command: 'ls' }, sessionToken })
    assert.equal(ran.error, undefined, `${said}: ${JSON.stringify(ran.error)}`)
    assert.equal(ran.result.success, true, `${said}: ${ran.result.contentItems[0].text}`)
    await d.finish(run)
  }
  assert.equal(d.dispatched.length, 3)
  assert.equal(d.calls.filter(c => c.method === 'thread/start').length, 1, '새 대화를 열지 않았다')
  assert.equal(d.calls.filter(c => c.method === 'thread/unsubscribe').length, 2, '화면처럼 말마다 다시 불러왔다')
})

test('도구가 바뀌면 옛 token은 듣지 않고, 다시 물으면 새 목록이 온다', async t => {
  const d = desk()
  t.after(() => d.adapter.dispose())
  const first = await d.chat.send({ message: '첫 말', profileEnabled: false })
  const old = JSON.parse((await d.egdesk(first, {})).result.contentItems[0].text).sessionToken
  await d.finish(first)
  d.tools.push({ ...runTool, name: 'egdesk_edit_file' })
  const second = await d.chat.send({ message: '둘째 말', profileEnabled: false, conversationId: first.conversationId })
  const refused = await d.egdesk(second, { action: 'egdesk_run_command', args: { command: 'ls' }, sessionToken: old })
  assert.equal(refused.result.success, false)
  assert.equal(d.dispatched.length, 0)
  const body = JSON.parse((await d.egdesk(second, {})).result.contentItems[0].text)
  assert.deepEqual(body.actions.map(a => a.action), ['egdesk_run_command', 'egdesk_edit_file'])
  const ran = await d.egdesk(second, { action: 'egdesk_edit_file', args: { command: 'x' }, sessionToken: body.sessionToken })
  assert.equal(ran.result.success, true)
})

test('도구 이름을 하나씩 등록해 시작한 옛 대화는 그 이름 그대로 실행기까지 간다', async t => {
  const passed = [], replies = []
  const controller = createCodexSingleToolController({ respond: (id, result) => replies.push({ id, result }), bridgePort: 1, getGuidanceContext: async () => ({}) })
  t.after(() => controller.dispose())
  assert.equal(controller.bindThread('old', [runTool], { continued: true }), true)
  const call = { id: 1, method: 'item/tool/call', params: { threadId: 'old', tool: 'egdesk_run_command', arguments: { command: 'ls' } } }
  assert.equal(controller.interceptServerRequest(call, undefined, message => passed.push(message)), false, '가로채지 않는다')
  // 이 앱에서 `egdesk` 하나로 시작한 대화에서는 전처럼 막는다.
  controller.bindThread('new', [runTool])
  assert.equal(controller.interceptServerRequest({ ...call, params: { ...call.params, threadId: 'new' } }, undefined, message => passed.push(message)), true)
})

const card = n => Array.from({ length: n }, (_, i) => ({ cardId: `card-${i}-abcdef0123456789`, kind: 'browser', title: `12월 배차 정산 확인 자료 ${i}` }))
const desktop = n => ({ bridgeOrigin: 'http://127.0.0.1:1', reachable: true, status: 'live', board: { id: 'board-1', title: '배차 정산 보드' }, boardRead: true,
  visibleCards: card(n), visibleCardsCount: n, visibleCardsRead: true, selectedCards: card(1), selectedCardsRead: true, ongoingWork: { activeRuns: [] }, ongoingWorkRead: true, unavailable: [] })
const webCardTools = [...CONTEXT_TOOL_SPECS.filter(s => ['egdesk_list_context', 'egdesk_read_source'].includes(s.name)),
  ...BROWSER_TOOL_SPECS, ...PAGE_TOOL_SPECS, BROWSER_TASK_TOOL_SPEC, ...PROCEDURE_TOOL_SPECS]

for (const [engine, limit] of [['Codex', undefined], ['Claude', CLAUDE_MCP_OUTPUT_LIMIT_TOKENS]]) test(`${engine}: 조작을 허락한 웹 카드의 도구가 모두 있어도 첫 답에 token과 모든 이름이 온다`, async t => {
  for (const cards of [0, 12, 60]) {
    const replies = [], passed = []
    const controller = createCodexSingleToolController({ respond: (id, result) => replies.push(result), bridgePort: 1, getGuidanceContext: async () => desktop(cards), ...(limit ? { outputLimitTokens: limit } : {}) })
    t.after(() => controller.dispose())
    controller.bindThread('t', webCardTools)
    const say = async args => {
      const before = replies.length + passed.length
      controller.interceptServerRequest({ id: before, method: 'item/tool/call', params: { threadId: 't', tool: 'egdesk', arguments: args } }, undefined, message => passed.push(message))
      for (let i = 0; i < 200 && replies.length + passed.length === before; i++) await new Promise(done => setTimeout(done, 5))
    }
    await say({})
    assert.equal(replies[0].success, true, replies[0].contentItems[0].text.slice(0, 200))
    const text = replies[0].contentItems[0].text, body = JSON.parse(text)
    assert.ok(Buffer.byteLength(text) <= (limit ?? CODEX_TOOL_OUTPUT_LIMIT_BYTES), `${Buffer.byteLength(text)}바이트`)
    assert.deepEqual(body.actions.map(a => a.action).sort(), webCardTools.map(s => s.name).sort())
    if (engine === 'Codex') assert.ok(body.actions.every(a => a.argsSchema), '인자의 꼴까지 온다')
    await say({ action: 'egdesk_browser_observe', args: { cardId: 'card-0-abcdef0123456789' }, sessionToken: body.sessionToken })
    assert.equal(passed[0]?.params.tool, 'egdesk_browser_observe', JSON.stringify(replies[1] ?? null))
  }
})
