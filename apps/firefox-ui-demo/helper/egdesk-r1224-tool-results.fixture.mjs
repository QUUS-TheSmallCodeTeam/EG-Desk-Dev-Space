// 대표님이 켜 두신 값 그대로, `egdesk` 하나로 묶은 채, 실제 실행기(파일, 명령, 자료 읽기)를 Claude와 Codex 대화에 붙인 책상. 엔진만 가짜다.
// 지금까지의 시험은 묶음을 켜지 않거나, 한 번만 보내거나, 짧은 자료만 봐서 크기 때문에 생기는 일을 잡지 못했다.
import assert from 'node:assert/strict'
import { rmSync, realpathSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const ON = ['BOARD_AGENTS', 'BOARD_DRAW', 'BROWSER_PROCEDURES', 'BROWSER_STEPS_UI', 'BROWSER_TASK_TOOL', 'DECISION_CALL_LOG', 'DRAFT_CHECK_BROWSER', 'MEMBRAIN_ONTOLOGY', 'NUNCHI', 'ONTOLOGY_SELF_SKIP',
  'OWN_TOOLS', 'PAGE_TOOLS', 'PLACE_CONTEXT', 'PLACE_TOPICS', 'TERMINAL_OPEN_URL', 'UPPER', 'REMEMBER_ENGINE', 'BOARD_THREAD_BIND', 'BOARD_CONSENT', 'BOARD_CHAT_RESTORE', 'CHAT_SETTINGS_BY_TALK', 'RUN_PROJECT_BY_TALK']
for (const name of ON) process.env[`EGDESK_${name}`] = 'on'

const { CodexChatRuntime } = await import('./codex-chat-runtime.mjs')
const { createCodexEngineAdapter } = await import('./codex-engine-adapter.mjs')
const { createClaudeEngineAdapter } = await import('./claude-engine-adapter.mjs')
const { ContextRuntime } = await import('./egdesk-context-runtime.mjs')
const { ImmutableContextStore } = await import('./egdesk-context-store.mjs')
const { createCommandExecutorProvider } = await import('./egdesk-command-executor.mjs')
const { createFileToolsProvider } = await import('./egdesk-file-tools.mjs')
const { createGateHookBroker } = await import('./egdesk-gate-hook-broker.mjs')
const { claudeToolResultBound } = await import('./egdesk-claude-limits.mjs')

export const CLAUDE_LIMIT = 10000 // EG-Desk가 claude에 주는 MAX_MCP_OUTPUT_TOKENS. 바이트로 잰다
export const CODEX_LIMIT = 40000 // openai/codex: 도구 답 10,000토큰, 토큰 하나에 4바이트
const clone = value => JSON.parse(JSON.stringify(value))

export function desk(t, { engine = 'claude', runner = async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 5 }), providers = [] } = {}) {
  const base = realpathSync(createPrivateQaTempDirectory('egdesk-tool-results-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'project'), empty = path.join(base, 'engine-folder')
  mkdirSync(root); mkdirSync(empty)
  const transports = [], replies = [], events = [], codexCalls = [], ran = []
  let chat = null, threads = 0, turns = 0, n = 0, message = 0
  const ledger = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  const workspaceOf = run => chat.runFolder(run)
  const executor = createCommandExecutorProvider({ mode: () => 'on', ledger, workspaceOf, runner: async input => { ran.push(input.command); return runner(input) } })
  const files = createFileToolsProvider({ mode: () => 'on', ledger, workspaceOf })
  const claude = createClaudeEngineAdapter({ env: {}, defaultCwd: root, singleToolMcp: true, bridgePort: 1, collectContextUsage: false,
    fetchImpl: async () => { throw new Error('no bridge in this test') },
    snapshot: () => ({ installed: true, version: '2.1.330', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'owner\x40example.invalid', label: 'Synthetic' } }),
    resolveExecutable: () => '/fake/claude',
    createTransport: options => {
      const transport = { options, sent: [], replies: [], closed: false,
        async start() {}, info: () => ({ init: { billsApiKey: false } }), async interrupt() {},
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl(id, answer) { this.replies.push({ id, ...clone(answer) }); return true },
        async close() { if (!this.closed) { this.closed = true; options.onExit() } } }
      transports.push(transport)
      return transport
    } })
  const request = async (method, params) => {
    codexCalls.push({ method, params })
    if (method === 'thread/start') return { thread: { id: `thread-${++threads}` }, cwd: params.cwd ?? root }
    if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd ?? root }
    if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
    if (method === 'turn/start') return { turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] } }
    if (method === 'config/read') return { config: {}, layers: [] }
    return { data: [], nextCursor: null }
  }
  const respond = (rpcId, result, error) => { replies.push({ rpcId, result, error }); return true }
  const codex = createCodexEngineAdapter({ request, respond, singleToolMcp: true, bridgePort: 1, fetchImpl: async () => { throw new Error('no bridge in this test') } })
  const contextStore = new ImmutableContextStore({ dataDir: path.join(base, 'context'), allowedRoots: [base] })
  const contexts = new ContextRuntime({ store: contextStore, reader: { read: async () => { throw new Error('the Codex Reader never serves these tests') }, disconnect() {} },
    // 다리와 같은 모양: Claude Reader 자리는 있지만 근거 값이 없어 살아 있지 않다(EGDESK_CLAUDE_READER 없음)
    readers: { claude: { estimateInput: () => 0, readiness: () => ({ ready: false, engineId: 'claude', code: 'ENGINE_CAPACITY_UNKNOWN' }), read: async () => { throw new Error('no Claude Reader') }, disconnect() {} } },
    getReadCapacity: () => null, getOwnerKey: () => 'codex-owner', getAuthority: hints => chat.contextAuthority(hints), schemaReady: () => true })
  chat = new CodexChatRuntime({ engines: [codex, claude], contexts, getOwnerKey: () => 'codex-owner', emit: event => events.push(event), emitLegacy: () => {}, verifyFile: async () => null,
    toolProviders: [executor, files, ...providers], ownTools: { mode: () => 'on', neutralFolder: () => empty } })
  chat.gateHookBroker = () => ledger // 다리에서와 같이 물음이 말의 시작과 끝을 안다
  claude.subscribe({ notification: (_, m) => chat.handleNotification(m), serverRequest: (_, m) => { void chat.handleServerRequest(m) }, connection: (id, s) => chat.setConnection(id, s.ready, s) })
  codex.subscribe({ serverRequest: (id, m, slot) => { void chat.handleServerRequest(m, id, slot) } })
  claude.syncStatus()
  chat.setConnection(true)
  const drain = async () => { await chat.queue; await new Promise(done => setImmediate(done)); await chat.queue }
  t.after(async () => { await claude.dispose(); codex.dispose?.(); await drain() })

  const route = { engineId: engine, clientThreadId: 'ui-talk', ...(engine === 'claude' ? { engineProfileId: 'claude-default' } : {}) }
  let conversationId = null, sessionToken = null, last = null
  const page = text => ({ kind: 'browser', label: '배차 정산 안내', sourceRef: { resourceId: `card-${++n}`, viewId: `card-${n}`, url: 'https://site.example/notice' },
    captureScope: { type: 'document-text', locator: 'body' }, content: { mime: 'text/plain', text, truncated: false } })
  const d = {
    base, root, chat, claude, codex, contexts, transports, replies, events, codexCalls, ran, ledger, drain, page,
    /** 화면처럼 보낸다: 말마다 profileEnabled가 함께 가고, 붙인 자료는 Reader 없이 읽는다고 알린다. */
    async say(text, { attach = [], ...extra } = {}) {
      const scope = engine === 'claude' && attach.length ? { expectedContextScope: contexts.capabilities(chat.contextAuthority({ ...route, ...(conversationId ? { conversationId } : {}) })).expectedContextScope } : {}
      const run = await chat.send({ ...route, message: text, requestId: `r-${++message}`, profileEnabled: false, cwd: root, ...(conversationId ? { conversationId } : {}),
        ...(attach.length ? { attachments: attach.map(page), contextCapabilities: { read: true, reader: false } } : {}), ...scope, ...extra })
      conversationId = run.conversationId
      last = run
      await drain()
      return run
    },
    /** 모델이 `egdesk`를 부른다. 돌려주는 것은 모델이 실제로 받는 글과, 엔진이 세는 크기. */
    async egdesk(args) {
      const id = `call-${++n}`
      let result
      if (engine === 'claude') {
        const transport = transports.at(-1)
        const direct = await transport.options.controlHandlers.mcp_message({ subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: n, method: 'tools/call', params: { name: 'egdesk', arguments: args } } }, { requestId: id })
        for (let i = 0; !direct?.write && i < 600 && !transport.replies.some(r => r.id === id); i++) await new Promise(done => setTimeout(done, 5))
        const write = direct?.write ?? transport.replies.find(r => r.id === id)?.write
        assert.ok(write, `no answer to ${JSON.stringify(args).slice(0, 200)}`)
        const mcp = write.response.response.mcp_response
        assert.equal(mcp.error, undefined, JSON.stringify(mcp.error))
        result = { isError: mcp.result.isError === true, text: mcp.result.content.map(c => c.text).join('\n'), size: claudeToolResultBound(mcp.result), limit: CLAUDE_LIMIT }
      } else {
        codex.serverRequest({ id, method: 'item/tool/call', params: { threadId: last.conversationId, turnId: last.runId, callId: id, tool: 'egdesk', arguments: args } })
        for (let i = 0; i < 600 && !replies.some(r => r.rpcId === id); i++) await new Promise(done => setTimeout(done, 5))
        const reply = replies.find(r => r.rpcId === id)
        assert.ok(reply, `no answer to ${JSON.stringify(args).slice(0, 200)}`)
        // Codex는 JSON-RPC 오류의 까닭을 모델에게 주지 않는다
        result = reply.result?.contentItems ? { isError: reply.result.success !== true, text: reply.result.contentItems.map(c => c.text).join('\n') } : { isError: true, text: 'dynamic tool request failed' }
        result.size = Buffer.byteLength(result.text); result.limit = CODEX_LIMIT
      }
      await drain()
      try { result.body = JSON.parse(result.text) } catch { result.body = null }
      return result
    },
    /** 안내를 한 번 받아 두고 그 token으로 action을 부른다. */
    async act(action, args) {
      if (!sessionToken) await d.guide()
      return d.egdesk({ action, args, sessionToken })
    },
    async guide() {
      const guide = await d.egdesk({})
      assert.equal(guide.isError, false, guide.text.slice(0, 300))
      sessionToken = guide.body.sessionToken
      return guide
    },
    get sessionToken() { return sessionToken },
    set sessionToken(value) { sessionToken = value },
    async finish(usage = null) {
      if (engine === 'claude') {
        const transport = transports.at(-1), sid = transport.options.sessionId || transport.options.resume
        if (usage) transport.options.onMessage({ type: 'assistant', parent_tool_use_id: null, session_id: sid, context_usage: { total_tokens: usage.usedTokens, raw_max_tokens: usage.window },
          message: { id: `m-${message}`, role: 'assistant', content: [{ type: 'text', text: '읽었습니다' }], usage: { input_tokens: usage.usedTokens, output_tokens: 1 } } })
        transport.options.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: sid })
      } else {
        if (usage) await chat.handleNotification({ method: 'thread/tokenUsage/updated', params: { threadId: last.conversationId, turnId: last.runId,
          tokenUsage: { modelContextWindow: usage.window, last: { totalTokens: usage.usedTokens }, total: { totalTokens: usage.usedTokens } } } })
        await chat.handleNotification({ method: 'turn/completed', params: { threadId: last.conversationId, turn: { id: last.runId, status: 'completed', items: [] } } })
      }
      await drain()
    },
    run: () => chat.runs.get(`${last.conversationId}/${last.runId}`),
  }
  return d
}
