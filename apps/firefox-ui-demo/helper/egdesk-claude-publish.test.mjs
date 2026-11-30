import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { rm, writeFile, unlink } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createChatEngineAuth } from './codex-bridge-engine-auth.mjs'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createContextHttpHandler } from './egdesk-context-http.mjs'
import { createPlanToolProvider } from './egdesk-plan-tool-provider.mjs'
import { ClaudeReaderClient } from './egdesk-claude-reader.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Real adapters, permission broker, MCP bridge, translator and durable store;
// only Claude's transport is fake. No CLI, login, OS input or model call.
const CWD = '/work/claude-original'
const OWNER = 'claude:claudeai:owner@example.com'
const sha256 = value => createHash('sha256').update(value).digest('hex')
const clone = value => JSON.parse(JSON.stringify(value))
const spec = name => ({ type: 'function', name, description: name,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false } })
const SPEC = spec('egdesk_list_context')
const tick = () => new Promise(resolve => setImmediate(resolve))

function withStore(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-runtime-claude-')
  const store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' })
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }) })
  return store
}

function reopenableStore(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-runtime-reopen-')
  const stores = []
  const open = () => { const store = openChatStore({ dataDir, ownerScope: 'local-desktop-test' }); stores.push(store); return store }
  t.after(async () => { for (const store of stores) store.close(); await rm(dataDir, { recursive: true, force: true }) })
  return { store: open(), reopen: () => { for (const store of stores) store.close(); return open() } }
}

function trackClaudeStarts(h) {
  const calls = []
  for (const method of ['startThread', 'startTurn']) {
    const original = h.claude[method]
    h.claude[method] = async (...args) => { calls.push(method); return original(...args) }
  }
  return calls
}

function harness(t, { store = null, env = {}, defaultCwd = CWD, toolProviders = [], contexts = null, residentLimit = 2,
  transportFailure = null, respondResult = true, getOwnerKey = () => null } = {}) {
  const transports = [], codexCalls = [], codexReplies = [], events = [], timers = [], requests = []
  let account = 'Owner@Example.com'
  let count = 0
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account, label: 'Claude Max' } }),
    env, defaultCwd, residentLimit, resolveExecutable: () => '/fake/claude',
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: timer => { timer.cleared = true },
    createTransport: options => {
      const transport = {
        options, sent: [], replies: [], closed: false,
        async start() { if (transportFailure) throw Object.assign(new Error('fake start failure'), { code: transportFailure }) },
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl(id, answer) { this.replies.push({ id, ...clone(answer) }); return respondResult },
        info: () => ({ init: { billsApiKey: false } }),
        async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } },
        message(message) { options.onMessage(message) },
        control(requestId, request) { return options.controlHandlers[request.subtype](request, { requestId }) },
      }
      transports.push(transport)
      return transport
    },
  })
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      codexCalls.push({ method, params })
      if (method === 'thread/start') return { thread: { id: `codex-${++count}` }, cwd: '/work/codex' }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++count}`, status: 'inProgress', items: [] } }
      throw new Error(`Unexpected Codex call: ${method}`)
    }, respond: (...args) => { codexReplies.push(args); return true },
  })
  const chat = new CodexChatRuntime({ engines: [codex, claude], store, requireStore: Boolean(store), getOwnerKey,
    contexts, toolProviders, emit: event => events.push(event), verifyFile: async () => null })
  const unsubscribe = claude.subscribe({
    notification: (_, message) => chat.handleNotification(message),
    serverRequest: (_, message) => { requests.push(message); chat.handleServerRequest(message) },
    connection: (id, state) => chat.setConnection(id, state.ready, state),
  })
  claude.syncStatus()
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  const complete = async (transport, extra = {}) => {
    transport.message({ type: 'result', subtype: 'success', is_error: false,
      session_id: transport.options.sessionId || transport.options.resume, ...extra })
    await drain()
  }
  t.after(async () => { unsubscribe(); await claude.dispose(); await drain() })
  const send = (extra = {}) => chat.send({ message: 'Test message', engineId: 'claude', clientThreadId: 'ui-claude', requestId: 'req-1', ...extra })
  const runOf = run => chat.runs.get(`${run.conversationId}/${run.runId}`)
  return { chat, claude, transports, codexCalls, codexReplies, events, timers, requests, send, runOf, drain, complete,
    setAccount: value => { account = value } }
}

const permission = (tool_name = 'Bash', input = { command: 'ls' }, extra = {}) => ({
  subtype: 'can_use_tool', tool_name, tool_use_id: 'toolu-1', input, ...extra,
})
const mcp = (method, params = {}) => ({ subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method, params } })

function http(h, { codexLoggedIn = false } = {}) {
  let refreshes = 0
  const auth = createChatEngineAuth({ chat: h.chat, refreshCodexAccount: async () => { refreshes++ }, getCodexAuth: () => ({ isLoggedIn: codexLoggedIn }) })
  const handler = createChatHttpHandler(h.chat, auth)
  const contextHandler = h.chat.contexts ? createContextHttpHandler(h.chat.contexts, auth) : null
  const call = async (method, path, body = {}) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method, url: path, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    const res = { writeHead(status) { this.status = status }, end(value) { this.body = JSON.parse(value) } }
    const url = new URL(`http://localhost${path}`)
    if (!contextHandler || !await contextHandler(req, res, url)) await handler(req, res, url)
    return res
  }
  return { refreshes: () => refreshes, call, post: (path, body) => call('POST', path, body), get: path => call('GET', path) }
}

function scopedContextHarness(t, { store = withStore(t), contextDir, readerFactory, ...options } = {}) {
  if (!contextDir) {
    contextDir = createPrivateQaTempDirectory('egdesk-claude-b2-')
    t.after(() => rm(contextDir, { recursive: true, force: true }))
  }
  const contextStore = new ImmutableContextStore({ dataDir: contextDir, allowedRoots: [contextDir] })
  let h
  const readerCalls = []
  const readerService = readerFactory?.(() => h)
  const contexts = new ContextRuntime({ store: contextStore,
    reader: { read: async input => { readerCalls.push(input); throw new Error('Codex Reader must never serve Claude') }, disconnect() {} },
    getOwnerKey: options.getOwnerKey || (() => null), getAuthority: hints => h.chat.contextAuthority(hints), schemaReady: () => true,
    ...(readerService ? { readers: { claude: readerService.reader }, getReadCapacity: readerService.getReadCapacity } : {}),
  })
  h = harness(t, { ...options, store, contexts })
  return { ...h, store, contexts, contextStore, contextDir, readerCalls, readerService }
}

const contextRoute = { engineId: 'claude', engineProfileId: 'claude-default', clientThreadId: 'ui-claude' }
const contextQuery = route => new URLSearchParams(route).toString()
async function contextIntent(api, route = contextRoute) {
  const result = await api.get(`/context/capabilities?${contextQuery(route)}`)
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.match(result.body.expectedContextScope, /^[a-f0-9]{64}$/)
  return { ...route, expectedContextScope: result.body.expectedContextScope }
}
const browserCapture = (text = 'SITE_CAPTURE_MARKER\n') => ({ kind: 'browser', label: 'Explicit site selection',
  sourceRef: { resourceId: 'site-card', viewId: 'site-view', url: 'https://site.example/document', browserProfileId: 'site-profile', siteAccount: 'site-user@different.example' },
  captureScope: { type: 'selection' }, content: { text, truncated: false },
})
async function readCaptured(h, run, sourceId, { requestId = 'source-read', range, query, readerSessionId, intent = 'Read exactly the selected immutable source' } = {}) {
  const transport = h.transports.at(-1)
  transport.control(requestId, mcp('tools/call', { name: 'egdesk_read_source', arguments: { snapshotId: sourceId, intent, ...(range ? { range } : {}), ...(query ? { query } : {}), ...(readerSessionId ? { readerSessionId } : {}) } }))
  await h.drain()
  await Promise.all([...h.contexts.calls.values()])
  await h.drain()
  return transport.replies.find(reply => reply.id === requestId)?.write.response.response.mcp_response.result
}

// ---- Round k (L84): EGDESK_CLAUDE_PUBLISH. Result and briefing publication for a Claude room, through the real HTTP, context runtime, store,
// chat runtime, Claude adapter and in-process MCP bridge; only Claude's transport is fake. ----
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs'
import { CONTEXT_TOOL_SPECS, CLAUDE_PUBLISH_NAMES } from './egdesk-context-runtime.mjs'

const PUBLISH_TOOLS = ['egdesk_publish_briefing', 'egdesk_publish_briefing_multi', 'egdesk_publish_briefing_regions', 'egdesk_publish_output']
function withFlag(value) {
  const before = process.env.EGDESK_CLAUDE_PUBLISH
  if (value === undefined) delete process.env.EGDESK_CLAUDE_PUBLISH; else process.env.EGDESK_CLAUDE_PUBLISH = value
  return () => { if (before === undefined) delete process.env.EGDESK_CLAUDE_PUBLISH; else process.env.EGDESK_CLAUDE_PUBLISH = before }
}
const toolNames = h => h.transports.at(-1).control('list', mcp('tools/list')).write.response.response.mcp_response.result.tools.map(tool => tool.name)
async function callTool(h, name, args, id = `call-${name}`) {
  const transport = h.transports.at(-1)
  transport.control(id, mcp('tools/call', { name, arguments: args }))
  await h.drain()
  await Promise.all([...h.contexts.calls.values()])
  await h.drain()
  const result = transport.replies.find(reply => reply.id === id)?.write.response.response.mcp_response.result
  return { result, text: result?.content?.[0]?.text, json: () => JSON.parse(result.content[0].text) }
}
async function publishTurn(t, { caps = { read: true, reader: false, publishBriefing: true }, withSource = false, requestId = 'publish-1' } = {}) {
  const h = scopedContextHarness(t), api = http(h), intent = await contextIntent(api)
  let capture = null
  if (withSource) {
    const captured = await api.post('/context/captures', { ...intent, attachments: [browserCapture()] })
    assert.equal(captured.status, 201, JSON.stringify(captured.body))
    capture = captured.body.captures[0]
  }
  const sent = await api.post('/chat/send', { ...intent, requestId, message: 'Publish the result', contextSnapshotIds: capture ? [capture.sourceId] : [], contextCapabilities: caps })
  return { ...h, api, intent, capture, sent }
}
const REPORT = { title: 'Weekly report', markdown: '# Weekly report\n\n- item one\n- item two\n', outputKey: 'weekly-report' }

test('flag on: a Claude send with no source and the publication grant binds a context; the Claude catalog gets the Codex publication tools', async t => {
  const restore = withFlag('on'); t.after(restore)
  const h = await publishTurn(t)
  assert.equal(h.sent.status, 202, JSON.stringify(h.sent.body))
  assert.equal(h.sent.body.accepted, true, JSON.stringify(h.sent.body))
  assert.deepEqual(toolNames(h), ['egdesk_list_context', 'egdesk_read_source', ...PUBLISH_TOOLS])
  const caps = await h.api.get(`/context/capabilities?${contextQuery(contextRoute)}`)
  assert.deepEqual(caps.body.tools, ['egdesk_list_context', 'egdesk_read_source', ...PUBLISH_TOOLS])
  assert.equal(caps.body.claudePublish, true)
  assert.equal(ChatState.supportsClaudeContext(caps.body, contextRoute), true)
  // the schemas are the Codex ones, unchanged
  const claudeSpecs = h.contexts.specs(h.chat.contextAuthority(contextRoute))
  for (const spec of claudeSpecs) assert.deepEqual(spec, CONTEXT_TOOL_SPECS.find(item => item.name === spec.name))
  assert.deepEqual(h.codexCalls, [])
})

test('flag on: egdesk_publish_output from Claude emits output.published, lands in run.outputs, reads back by its own conversation only', async t => {
  const restore = withFlag('on'); t.after(restore)
  const h = await publishTurn(t)
  const reply = await callTool(h, 'egdesk_publish_output', REPORT)
  assert.notEqual(reply.result.isError, true, reply.text)
  const body = reply.json()
  assert.equal(body.output.outputKey, 'weekly-report')
  assert.equal(body.output.version, 1)
  assert.equal(body.output.title, 'Weekly report')
  assert.equal(body.output.markdown, undefined, 'the model never gets its own markdown echoed')
  assert.match(body.shown, /Canvas result chip/)
  const published = h.events.filter(event => event.event === 'output.published')
  assert.equal(published.length, 1)
  assert.equal(published[0].details.output.id, body.output.id)
  assert.equal(published[0].details.output.markdown, undefined, 'metadata only on the event stream')
  const run = h.runOf(h.sent.body)
  assert.deepEqual(run.context.outputs.map(output => [output.id, output.outputKey, output.version]), [[body.output.id, 'weekly-report', 1]])
  // the screen folds the event into the same chip data a Codex room gets
  const chip = ChatState.publishedOutputRecord(published[0].details.output)
  assert.deepEqual([chip.id, chip.outputKey, chip.version, chip.title], [body.output.id, 'weekly-report', 1, 'Weekly report'])
  // a second publish with the same key is version 2
  const second = (await callTool(h, 'egdesk_publish_output', { ...REPORT, markdown: '# Weekly report\n\nrevised\n' }, 'again')).json()
  assert.equal(second.output.version, 2)
  // the chip's GET: the room's own route reads it, another conversation's route does not
  const bound = { ...contextRoute, conversationId: h.sent.body.conversationId }
  const read = await h.api.get(`/context/outputs/${body.output.id}?${contextQuery(bound)}`)
  assert.equal(read.status, 200, JSON.stringify(read.body))
  assert.match(read.body.markdown, /item one/)
  const list = await h.api.get(`/context/outputs?${contextQuery({ ...bound })}&conversationId=${h.sent.body.conversationId}`)
  assert.equal(list.status, 200, JSON.stringify(list.body))
  const other = await h.api.get(`/context/outputs/${body.output.id}?${contextQuery({ ...contextRoute, conversationId: 'another-conversation' })}`)
  assert.notEqual(other.status, 200, 'another conversation route never reads this result')
  await h.complete(h.transports[0])
})

test('flag on: Claude briefing publish, read, and step comment save work like Codex; a briefing of another conversation is refused', async t => {
  const restore = withFlag('on'); t.after(restore)
  const h = await publishTurn(t, { withSource: true })
  assert.equal(h.sent.body.accepted, true, JSON.stringify(h.sent.body))
  const reply = await callTool(h, 'egdesk_publish_briefing_multi', { title: 'Walkthrough', steps: [
    { id: 's1', text: 'Look at the captured page', fallback: 'the captured page', targets: [{ sourceId: h.capture.sourceId }] }] })
  assert.notEqual(reply.result.isError, true, reply.text)
  const briefing = reply.json().briefing
  assert.equal(briefing.title, 'Walkthrough')
  assert.equal(h.events.filter(event => event.event === 'briefing.published').length, 1)
  const bound = { ...contextRoute, conversationId: h.sent.body.conversationId }
  const got = await h.api.get(`/context/briefings/${briefing.id}?${contextQuery(bound)}`)
  assert.equal(got.status, 200, JSON.stringify(got.body))
  assert.equal(got.body.conversationId, h.sent.body.conversationId)
  const comment = await h.api.post(`/context/briefings/${briefing.id}/comments?${contextQuery(bound)}`, { stepId: 's1', text: 'Check the second heading', clientRequestId: randomUUID() })
  assert.equal(comment.status, 201, JSON.stringify(comment.body))
  assert.equal(comment.body.comment.stepId, 's1')
  const listed = await h.api.get(`/context/briefings/${briefing.id}/comments?${contextQuery(bound)}`)
  assert.equal(listed.body.comments.length, 1)
  // another conversation of the same room route is refused
  const elsewhere = { ...contextRoute, conversationId: 'some-other-conversation' }
  const refused = await h.api.get(`/context/briefings/${briefing.id}?${contextQuery(elsewhere)}`)
  assert.notEqual(refused.status, 200)
  await h.complete(h.transports[0])
})

test('flag on: permission follows the send. Without the grant the publication tools are refused, and nothing is stored', async t => {
  const restore = withFlag('on'); t.after(restore)
  const h = await publishTurn(t, { withSource: true, caps: { read: true, reader: false, publishBriefing: false } })
  assert.equal(h.sent.body.accepted, true, JSON.stringify(h.sent.body))
  const output = await callTool(h, 'egdesk_publish_output', REPORT)
  assert.equal(output.result.isError, true)
  assert.equal(h.events.some(event => event.event === 'output.published'), false)
  const briefing = await callTool(h, 'egdesk_publish_briefing', { title: 'No', steps: [{ id: 's', text: 't', fallback: 'f', target: { sourceId: h.capture.sourceId } }] }, 'brief')
  assert.equal(briefing.result.isError, true)
  assert.equal(h.events.some(event => event.event === 'briefing.published'), false)
  // egdesk_capture_output stays Codex-only
  const capture = await callTool(h, 'egdesk_capture_output', { artifactId: 'x' }, 'cap')
  assert.equal(capture.result?.isError ?? true, true)
  await h.complete(h.transports[0])
})

test('flag off: a Claude room is exactly as before (two tools, no claudePublish, grant and publish refused, output routes closed)', async t => {
  const restore = withFlag(undefined); t.after(restore)
  const refused = await publishTurn(t)
  assert.equal(refused.sent.status, 409, JSON.stringify(refused.sent.body))
  assert.equal(refused.sent.body.code, 'CONTEXT_TOOL_UNSUPPORTED')
  assert.equal(refused.sent.body.accepted, false)
  const h = await publishTurn(t, { withSource: true, caps: { read: true, reader: false, publishBriefing: false } })
  assert.equal(h.sent.body.accepted, true, JSON.stringify(h.sent.body))
  assert.deepEqual(toolNames(h), ['egdesk_list_context', 'egdesk_read_source'])
  const caps = await h.api.get(`/context/capabilities?${contextQuery(contextRoute)}`)
  assert.deepEqual(caps.body.tools, ['egdesk_list_context', 'egdesk_read_source'])
  assert.equal(Object.hasOwn(caps.body, 'claudePublish'), false)
  assert.equal(ChatState.supportsClaudeContext(caps.body, contextRoute), true)
  const output = await callTool(h, 'egdesk_publish_output', REPORT)
  assert.equal(output.result?.isError ?? true, true, 'the tool does not exist for the process')
  assert.equal(h.events.some(event => event.event === 'output.published'), false)
  const bound = { ...contextRoute, conversationId: h.sent.body.conversationId }
  for (const route of [`/context/outputs?${contextQuery(bound)}`, `/context/briefings/00000000-0000-4000-8000-000000000000?${contextQuery(bound)}`, `/context/outputs/00000000-0000-4000-8000-000000000000?${contextQuery(bound)}`]) {
    const closed = await h.api.get(route)
    assert.equal(closed.status, 409, route)
    assert.equal(closed.body.code, 'CONTEXT_TOOL_UNSUPPORTED')
  }
  await h.complete(h.transports[0])
})

test('Codex path is unchanged by the flag: its tool list, descriptor and the briefing comment authority', async t => {
  for (const value of [undefined, 'on']) {
    const restore = withFlag(value)
    try {
      const contexts = new ContextRuntime({ store: {}, reader: {}, schemaReady: () => true, getOwnerKey: () => null })
      assert.deepEqual([...CLAUDE_PUBLISH_NAMES].sort(), [...PUBLISH_TOOLS].sort())
      assert.deepEqual(contexts.specs({ engineId: 'codex' }).map(spec => spec.name), CONTEXT_TOOL_SPECS.map(spec => spec.name))
      assert.deepEqual(contexts.specs({ engineId: 'claude' }).map(spec => spec.name),
        value === 'on' ? ['egdesk_list_context', 'egdesk_read_source', ...PUBLISH_TOOLS] : ['egdesk_list_context', 'egdesk_read_source'])
      // Claude briefing comments need the flag; with no authority getter they refuse either way (verified route required)
      assert.throws(() => contexts.assertBriefingCommentAuthority({ engineId: 'claude', engineProfileId: 'p', clientThreadId: 'c', conversationId: 'x' }), e => e.code === 'CONTEXT_THREAD_REQUIRED')
    } finally { restore() }
  }
})

test('screen state: chip, request offer, comment editor and descriptor follow the bridge capability, not the engine', () => {
  const claudeThread = { engineId: 'claude', contextToolsAvailable: true }
  const message = { role: 'assistant', content: 'A longer answer to follow', status: 'completed', outputs: [] }
  assert.equal(ChatState.claudePublishAvailable({ chatCapabilities: ['send'] }), false)
  assert.equal(ChatState.claudePublishAvailable({ chatCapabilities: ['send', 'claude-publish'] }), true)
  assert.equal(ChatState.briefingCommentsSupported('claude', { chatCapabilities: ['send'] }), false)
  assert.equal(ChatState.briefingCommentsSupported('claude', { chatCapabilities: ['claude-publish'] }), true)
  assert.equal(ChatState.briefingCommentsSupported('codex', { chatCapabilities: [] }), true)
  assert.equal(BriefingState.briefingRequestOffer(claudeThread, message), null)
  assert.equal(BriefingState.briefingRequestOffer(claudeThread, message, { claudePublish: false }), null)
  assert.ok(BriefingState.briefingRequestOffer(claudeThread, message, { claudePublish: true }))
  assert.ok(BriefingState.briefingRequestOffer({ engineId: 'codex', contextToolsAvailable: true }, message))
  // a send with no source asks for the grant only on a new room or one that registered context tools
  const on = { chatCapabilities: ['claude-publish'] }
  assert.equal(ChatState.claudePublishSendWanted({}, on), true)
  assert.equal(ChatState.claudePublishSendWanted({ conversationId: 'c' }, on), false)
  assert.equal(ChatState.claudePublishSendWanted({ conversationId: 'c', contextToolsAvailable: true }, on), true)
  assert.equal(ChatState.claudePublishSendWanted({}, { chatCapabilities: [] }), false)
  // the request body carries the grant only when the screen set it
  const base = { engineId: 'claude', contextCapabilities: { reader: false, publishBriefing: true } }
  const thread = { id: 't', messages: [] }
  for (const [grant, want] of [[true, true], [false, false], [undefined, false]]) {
    const request = ChatState.buildChatRequest({ ...thread }, 'hi', 'r1', { ...base, contextCapabilities: { reader: false, publishBriefing: grant } })
    assert.equal(request.contextCapabilities.publishBriefing, want)
  }
})
