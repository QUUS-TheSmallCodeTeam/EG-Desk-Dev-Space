import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(predicate, label = 'expected state') {
  for (let count = 0; count < 1000; count += 1) { if (await predicate()) return; await delay(3) }
  assert.fail(`${label} did not arrive`)
}
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
const close = server => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) })

// A stand-in OAuth provider: /authorize redirects to the app's loopback
// callback with a one-time code, the way a real provider's consent step ends.
async function mockOAuthProvider(t) {
  const issued = []
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/authorize') {
      const code = `MOCK-CODE-${issued.length + 1}`
      issued.push(code)
      res.writeHead(302, { Location: `/oauth/callback?code=${code}&state=${url.searchParams.get('state')}` })
      return res.end()
    }
    if (url.pathname === '/oauth/callback') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      return res.end('Authentication complete. You may close this window.')
    }
    res.writeHead(404); res.end()
  })
  const port = await listen(server)
  t.after(() => close(server))
  return { origin: `http://127.0.0.1:${port}`, issued }
}

async function bridge(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-workflow-'))
  const frames = []
  const turnStarts = []
  let runtime = null
  let threads = 0, turns = 0
  const chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `native-thread-${++threads}` } }
      if (method === 'turn/start') { turnStarts.push(params); return { turn: { id: `native-turn-${++turns}`, status: 'inProgress', items: [] } } }
      if (method === 'turn/interrupt') return {}
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] } }
      throw new Error(`Unexpected native RPC ${method}`)
    },
    respond: () => {}, verifyFile: async () => null,
    emit: event => { frames.push(event); runtime?.onChatEvent(event) },
  })
  chat.setConnection(true)
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    void runtime.handle(req, res, url).then(handled => { if (!handled) { res.writeHead(404); res.end('{}') } })
  })
  const port = await listen(server)
  runtime = await openWorkflowRuntime({ dataDir, chat, port, broadcast: frame => frames.push(frame),
    ensureAuth: async () => {}, getOwnerKey: () => 'id:test-account' })
  t.after(async () => { await runtime.close(); await close(server); await rm(dataDir, { recursive: true, force: true }) })
  const base = `http://127.0.0.1:${port}`
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) })
    return { status: response.status, body: await response.json() }
  }
  async function finishTurn(index, status = 'completed') {
    const thread = turnStarts[index].threadId
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: thread, turn: { id: `native-turn-${index + 1}`, status, items: [] } } })
    await chat.queue
  }
  return { runtime, chat, frames, turnStarts, call, finishTurn, dataDir }
}

const graphScope = value => ({ graphId: value.graphId, requestId: value.requestId, runId: value.runId, parentTaskId: value.parentTaskId, requestedBy: value.requestedBy })
const taskOf = (state, taskId) => state.graph.tasks.find(entry => entry.taskId === taskId)

test('BRW-04: a local mock OAuth redirect, reported by the screen, opens the oauth gate and the next Agent task starts by itself', async t => {
  const provider = await mockOAuthProvider(t)
  const h = await bridge(t)
  const boardId = 'board-login'
  const prepare = await h.call('POST', '/task-sources', { boardId, message: 'Run gh auth login and wait for the browser step.', cwd: h.dataDir })
  const follow = await h.call('POST', '/task-sources', { boardId, message: 'List the repositories now that GitHub login is done.' })
  assert.equal(prepare.status, 201)
  assert.match(prepare.body.sourceRef, /^task-source-/)
  const graph = { graphId: 'graph-login', requestId: 'request-login', runId: 'run-parent', parentTaskId: null, requestedBy: 'local-user', tasks: [
    { taskId: 'start-login', ownerId: 'agent-coder', sourceRef: prepare.body.sourceRef, dependsOn: [], approvalRequired: false },
    { taskId: 'list-repos', ownerId: 'agent-coder', sourceRef: follow.body.sourceRef, dependsOn: ['start-login'], approvalRequired: false,
      gates: [{ gateId: 'github-login', kind: 'oauth', origin: provider.origin, pathPrefix: '/oauth/callback', cardId: 'card-login' }] },
  ] }
  assert.equal((await h.call('POST', '/tasks/submit', { boardId, graph })).status, 201)
  const activated = await h.call('POST', '/tasks/activate', { boardId, scope: graphScope(graph) })
  assert.equal(activated.status, 200)
  await until(() => h.turnStarts.length === 1, 'first native turn')
  assert.equal(JSON.stringify(h.turnStarts[0]).includes('Run gh auth login'), true)

  await h.finishTurn(0)
  await until(async () => taskOf((await h.call('GET', `/tasks/state?graphId=${graph.graphId}`)).body, 'start-login').status === 'completed', 'upstream completion')
  let state = (await h.call('GET', `/tasks/state?graphId=${graph.graphId}`)).body
  assert.equal(taskOf(state, 'list-repos').status, 'waiting-on-dependency')
  assert.deepEqual(taskOf(state, 'list-repos').gates.map(gate => [gate.gateId, gate.kind, gate.status]),
    [['task:start-login', 'task', 'satisfied'], ['github-login', 'oauth', 'waiting']])

  // Navigation to the callback, a look-alike origin and another card do not count.
  const callbackUrl = `${provider.origin}/oauth/callback`
  assert.equal((await h.call('POST', '/events/browser', { cardId: 'card-login', kind: 'navigated', url: callbackUrl })).status, 202)
  assert.equal((await h.call('POST', '/events/browser', { cardId: 'card-login', kind: 'oauthCompleted', url: callbackUrl.replace('127.0.0.1', 'localhost') })).status, 202)
  assert.equal((await h.call('POST', '/events/browser', { cardId: 'card-other', kind: 'oauthCompleted', url: callbackUrl })).status, 202)
  await h.runtime.bus.flush()
  assert.equal(h.turnStarts.length, 1)

  // The Browser card follows the provider's redirect to the loopback callback ...
  const consent = await fetch(`${provider.origin}/authorize?client_id=egdesk-test&state=s1`, { redirect: 'manual' })
  assert.equal(consent.status, 302)
  const landed = await fetch(new URL(consent.headers.get('location'), provider.origin))
  assert.match(await landed.text(), /Authentication complete/)
  assert.ok(landed.url.includes('code=MOCK-CODE-1'))
  // ... and the screen reports where it landed; the bridge keeps origin + path only.
  const reported = await h.call('POST', '/events/browser', { cardId: 'card-login', kind: 'oauthCompleted', url: landed.url })
  assert.equal(reported.status, 202)
  assert.deepEqual([reported.body.event.origin, reported.body.event.path], [provider.origin, '/oauth/callback'])

  await until(() => h.turnStarts.length === 2, 'downstream native turn')
  assert.equal(JSON.stringify(h.turnStarts[1]).includes('List the repositories'), true)
  state = (await h.call('GET', `/tasks/state?graphId=${graph.graphId}`)).body
  assert.equal(taskOf(state, 'list-repos').status, 'running')
  const login = taskOf(state, 'list-repos').gates.find(gate => gate.gateId === 'github-login')
  assert.equal(login.status, 'satisfied')
  assert.equal(login.satisfiedBy, 'browser.oauthCompleted')

  // SSE frames: every workflow event and task change reached the screen, and no one-time code did.
  const workflowFrames = h.frames.filter(frame => frame.type === 'workflow.event')
  assert.deepEqual(workflowFrames.map(frame => frame.event.topic), ['browser.navigated', 'browser.oauthCompleted', 'browser.oauthCompleted', 'browser.oauthCompleted'])
  assert.equal(JSON.stringify(h.frames).includes('MOCK-CODE'), false)
  const changes = h.frames.filter(frame => frame.type === 'task.graph' && frame.graphId === graph.graphId).map(frame => frame.change)
  for (const change of ['graph-submitted', 'graph-activated', 'task-started', 'task-outcome-recorded', 'task-gate-satisfied']) assert.ok(changes.includes(change), change)
  const last = h.frames.filter(frame => frame.type === 'task.graph').at(-1)
  assert.ok(!/"receiptId"|"receipt"|"approvalReceipt"/.test(JSON.stringify(last.graph)), 'public graph frames carry no private receipts')
  assert.ok(taskOf(last, 'start-login').evidenceRefs.length === 1, 'evidence references stay visible')
  assert.deepEqual(h.runtime.snapshot().tasks, 'ready')
  await until(() => h.frames.some(frame => frame.type === 'task.native'), 'native change hint')
  assert.deepEqual(Object.keys(h.frames.find(frame => frame.type === 'task.native')), ['type', 'v', 'ts'])
})

test('manual continue is the fallback: POST /tasks/continue opens one waiting gate; stale or foreign gates are refused', async t => {
  const h = await bridge(t)
  const boardId = 'board-manual'
  const source = await h.call('POST', '/task-sources', { boardId, message: 'Upload the report once the file is ready.' })
  const graph = { graphId: 'graph-manual', requestId: 'request-manual', runId: 'run-manual', parentTaskId: null, requestedBy: 'local-user', tasks: [
    { taskId: 'upload', ownerId: 'agent-ops', sourceRef: source.body.sourceRef, dependsOn: [], approvalRequired: false,
      gates: [{ gateId: 'report-arrived', kind: 'file', root: 'root-unknown', relativeGlob: 'report.pdf' }] },
  ] }
  await h.call('POST', '/tasks/submit', { boardId, graph })
  await h.call('POST', '/tasks/activate', { boardId, scope: graphScope(graph) })
  assert.equal(h.turnStarts.length, 0)
  assert.equal((await h.call('POST', '/tasks/continue', { boardId, scope: graphScope(graph), taskId: 'upload', gateId: 'missing' })).status, 409)
  assert.equal((await h.call('POST', '/tasks/continue', { boardId: 'board-other', scope: graphScope(graph), taskId: 'upload', gateId: 'report-arrived' })).status, 409)
  const foreign = await h.call('POST', '/tasks/continue', { boardId, scope: graphScope(graph), taskId: 'upload', gateId: 'report-arrived' }, { origin: 'https://evil.example' })
  assert.equal(foreign.status, 403)
  const continued = await h.call('POST', '/tasks/continue', { boardId, scope: graphScope(graph), taskId: 'upload', gateId: 'report-arrived' })
  assert.equal(continued.status, 200)
  assert.deepEqual(continued.body.graph.tasks[0].gates.map(gate => [gate.status, gate.satisfiedBy]), [['satisfied', 'user.action']])
  await until(() => h.turnStarts.length === 1, 'continued native turn')
  assert.equal((await h.call('POST', '/tasks/continue', { boardId, scope: graphScope(graph), taskId: 'upload', gateId: 'report-arrived' })).status, 409)
  assert.ok(h.frames.some(frame => frame.type === 'workflow.event' && frame.event.topic === 'user.action'))
})

test('Terminal exit, sign-in changes and connected-root changes reach the bus; auth carries signedIn only', async t => {
  const h = await bridge(t)
  h.runtime.observeAuth({ signedIn: false, accountKey: 'false:' })
  h.runtime.observeAuth({ signedIn: true, accountKey: 'true:email:someone@example.com' })
  h.runtime.observeAuth({ signedIn: true, accountKey: 'true:email:someone@example.com' })
  h.runtime.observeAuth({ signedIn: false, accountKey: 'false:' })
  h.runtime.publishTerminalExit({ sessionId: 'term-abc', exitCode: 0, signal: null, exitSource: 'pty.onExit' })
  await h.runtime.bus.flush()
  const events = h.frames.filter(frame => frame.type === 'workflow.event').map(frame => frame.event)
  assert.deepEqual(events.map(event => [event.topic, event.payload]), [
    ['auth.changed', { signedIn: true }], ['auth.changed', { signedIn: false }],
    ['terminal.exit', { sessionId: 'term-abc', exitCode: 0, signal: null }],
  ])
  assert.equal(JSON.stringify(h.frames).includes('someone@example.com'), false)
  assert.equal(h.runtime.watchRoot({ rootId: 'root-1', absolutePath: h.dataDir }), true)
  assert.equal(h.runtime.snapshot().watchedRoots, 1)
  const recent = await h.call('GET', '/events/recent?since=1')
  assert.deepEqual(recent.body.events.map(event => event.seq), [2, 3])
})

test('when task storage cannot open, events keep working and task routes answer 503', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-workflow-broken-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  const runtime = await openWorkflowRuntime({ dataDir, chat: {}, port: 39218, ensureAuth: async () => {}, getOwnerKey: () => null,
    openStores: async () => { throw new Error('disk unavailable') } })
  t.after(() => runtime.close())
  assert.equal(runtime.snapshot().tasks, 'unavailable')
  assert.equal(runtime.snapshot().taskError, 'disk unavailable')
  const res = { status: null, body: null, setHeader() {}, writeHead(status) { this.status = status }, end(text) { this.body = JSON.parse(text) } }
  const req = { method: 'GET', url: '/tasks/state?graphId=g', headers: { host: '127.0.0.1:39218' }, socket: { remoteAddress: '127.0.0.1' } }
  assert.equal(await runtime.handle(req, res, new URL('http://127.0.0.1:39218/tasks/state?graphId=g')), true)
  assert.equal(res.status, 503)
  assert.equal(await runtime.handle({ ...req, url: '/chat/send' }, res, new URL('http://127.0.0.1:39218/chat/send')), false)
  runtime.publishTerminalExit({ sessionId: 'term-1', exitCode: 1 })
  assert.equal(runtime.bus.recent({ owner: 'egdesk-local' }).events.length, 1)
})

test('the bridge opens the workflow runtime after Chat, mounts its routes behind the loopback guard and feeds it terminal, auth, file and chat events', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const at = text => { const index = source.indexOf(text); assert.notEqual(index, -1, `missing server marker: ${text}`); return index }
  at("import { WORKFLOW_OWNER, openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'")
  const files = at('const localFiles = createEGDeskFileMount({ dataDir, port: BRIDGE_PORT, onRootRegistered: root => {')
  assert.ok(at('let workflow = null') < files)
  const rootCallback = source.slice(files, at('const contextStore = new ImmutableContextStore({'))
  assert.match(rootCallback, /contexts\?\.noteRoot\(root\)/)
  assert.match(rootCallback, /workflow\?\.watchRoot\(root\)/)
  assert.ok(at('let workflow = null') < at('const chat = new CodexChatRuntime({'))
  assert.ok(at('  profiles: profileStore,') > at('const chat = new CodexChatRuntime({'))
  // CU-01/02 also hands chat events to the host-activity timeline (computer.used).
  // P6c (round 20261215) appended recordingTimeline?.onChatEvent?.(event) to the same line; the workflow and host-activity hand-offs are unchanged.
  at('  emit: event => { broadcast(event, 2); workflow?.onChatEvent(event); hostControl.onChatEvent(event); recordingTimeline?.onChatEvent?.(event) },')
  const open = at('workflow = await openWorkflowRuntime({')
  at("import { createChatEngineAuth } from './codex-bridge-engine-auth.mjs'")
  const auth = at('const ensureChatAuth = createChatEngineAuth({ chat, refreshCodexAccount: refreshAccountState, getCodexAuth: () => authState })')
  assert.ok(at('const chat = new CodexChatRuntime({') < auth && auth < open)
  assert.ok(auth < at('const handleChatHttp = createChatHttpHandler(chat, ensureChatAuth)'))
  at("  ensureAuth: hints => ensureChatAuth(hints), getOwnerKey: () => publicAuthIdentityKey(authState), maxConcurrency: 2,")
  // CODE-06 added the typed-command watch: it shares the workflow bus and owner scope, and the registry still feeds exits to the runtime.
  const runWatch = at('const terminalRunWatch = createTerminalRunWatch({ bus: workflow?.bus ?? null, owner: WORKFLOW_OWNER })')
  assert.ok(open < runWatch, 'the watch reads workflow.bus, so the runtime opens first')
  // The registry still publishes every confirmed exit to the workflow bus; the run watch is reached through the terminal state watch
  // (a pass-through wrapper that is inert unless EGDESK_TERMINAL_JUDGE is set), which wraps exactly that run watch.
  const stateWatch = at('const terminalStateWatch = createTerminalStateWatch({ runWatch: terminalRunWatch, flag: () => process.env.EGDESK_TERMINAL_JUDGE,')
  assert.ok(runWatch < stateWatch)
  // P6c (round 20261215) added recordingTimeline?.onTerminalExit?.(receipt) and the recordingTimeline.wrapTerminalRunWatch(...) wrapper (identity when the timeline is off); the registry still publishes to the workflow bus and wraps the same state watch.
  assert.ok(stateWatch < at('const terminalRegistry = new TerminalSessionRegistry({ onExit: receipt => { terminalStateWatch.noteExit(receipt); workflow?.publishTerminalExit(receipt); recordingTimeline?.onTerminalExit?.(receipt) }, runWatch: recordingTimeline?.enabled?.() ? recordingTimeline.wrapTerminalRunWatch(terminalStateWatch) : terminalStateWatch })'))
  const update = source.slice(at('function updateAuthState(patch, { broadcastStatus = true } = {}) {'), at('function authStatusTextFor(snapshot) {'))
  assert.match(update, /workflow\?\.observeAuth\(\{ signedIn: authState\.isLoggedIn === true, accountKey: modelAccountKey\(authState\) \}\)\n {2}engineStatus\.check\(\)\n\}/)
  const mount = at('if (await workflow.handle(req, res, url)) return')
  assert.ok(at('if (!guardBridgeRequest(req, BRIDGE_PORT))') < mount)
  assert.ok(at('if (await localFiles.handle(req, res, url)) return') < mount)
  assert.ok(at("if (req.method === 'GET' && route === '/events') {") < mount)
  assert.ok(mount < at('if (await handleChatHttp(req, res, url)) return'))
  assert.ok(mount < at('if (await handleTerminalHttp(req, res, url)) return'))
  at('      workflow: workflow.snapshot(),')
  const shutdown = source.slice(at('async function shutdown() {'), at("process.on('SIGINT', shutdown)"))
  assert.ok(shutdown.indexOf('await workflow?.close()') < shutdown.indexOf('process.exit(0)'))
})

test('task sources persist privately in the workflow store, stay bound to Board and owner, and drop the oldest past the bounds', async t => {
  const { openTaskSourceRegistry } = await import('./egdesk-task-sources.mjs')
  const { stat } = await import('node:fs/promises')
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'egdesk-sources-')), 'task-sources')
  const opened = []
  t.after(async () => { for (const registry of opened) registry.close(); await rm(path.dirname(directory), { recursive: true, force: true }) })
  const open = async options => { const registry = await openTaskSourceRegistry(options); opened.push(registry); return registry }
  let owner = 'owner-hash-A'
  const first = await open({ directory, getOwnerKey: () => owner, maxSources: 2 })
  const a = await first.register({ boardId: 'board-1', message: 'first task', cwd: '/tmp' })
  const b = await first.register({ boardId: 'board-1', message: 'second task' })
  await assert.rejects(first.register({ boardId: 'board-1', message: 'x', cwd: 'relative' }), { code: 'TASK_SOURCE_INPUT' })
  await assert.rejects(first.register({ boardId: '../board', message: 'x' }), { code: 'TASK_SOURCE_INPUT' })
  assert.equal((await stat(path.join(directory, 'workflow.sqlite'))).mode & 0o777, 0o600)
  const reopened = await open({ directory, getOwnerKey: () => owner, maxSources: 2 })
  assert.deepEqual(reopened.resolve({ binding: { sourceRef: a.sourceRef }, boardId: 'board-1' }), { message: 'first task', cwd: '/tmp' })
  assert.throws(() => reopened.resolve({ binding: { sourceRef: a.sourceRef }, boardId: 'board-2' }), { code: 'TASK_INPUT_UNRESOLVED' })
  owner = 'owner-hash-B'
  assert.throws(() => reopened.resolve({ binding: { sourceRef: b.sourceRef }, boardId: 'board-1' }), { code: 'TASK_INPUT_UNRESOLVED' })
  owner = 'owner-hash-A'
  await reopened.register({ boardId: 'board-1', message: 'third task' })
  assert.throws(() => reopened.resolve({ binding: { sourceRef: a.sourceRef }, boardId: 'board-1' }), { code: 'TASK_INPUT_UNRESOLVED' }, 'oldest dropped')
  assert.equal(reopened.stats().sources, 2)
  const third = await open({ directory, getOwnerKey: () => owner, maxSources: 2 })
  assert.throws(() => third.resolve({ binding: { sourceRef: a.sourceRef }, boardId: 'board-1' }), { code: 'TASK_INPUT_UNRESOLVED' }, 'the drop was saved')
  assert.equal(third.stats().sources, 2)
})

test('a task-sources.json written before is imported once and kept; a tampered one is refused and left for inspection', async t => {
  const { openTaskSourceRegistry } = await import('./egdesk-task-sources.mjs')
  const { readFile, writeFile, mkdir } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-sources-legacy-'))
  const opened = []
  t.after(async () => { for (const registry of opened) registry.close(); await rm(root, { recursive: true, force: true }) })
  const open = async options => { const registry = await openTaskSourceRegistry(options); opened.push(registry); return registry }
  const sources = [['task-source-old-1', { boardId: 'board-1', owner: 'owner-hash-A', message: 'written before', cwd: '/tmp' }]]
  const envelope = list => JSON.stringify({ version: 1, digest: createHash('sha256').update(JSON.stringify(list)).digest('hex'), sources: list })
  const good = path.join(root, 'good')
  await mkdir(good, { mode: 0o700 })
  await writeFile(path.join(good, 'task-sources.json'), envelope(sources), { mode: 0o600 })
  const registry = await open({ directory: good, getOwnerKey: () => 'owner-hash-A' })
  assert.deepEqual(registry.resolve({ binding: { sourceRef: 'task-source-old-1' }, boardId: 'board-1' }), { message: 'written before', cwd: '/tmp' })
  await registry.register({ boardId: 'board-1', message: 'written after' })
  assert.equal(await readFile(path.join(good, 'task-sources.json'), 'utf8'), envelope(sources), 'the old file is never rewritten')
  assert.equal((await open({ directory: good, getOwnerKey: () => 'owner-hash-A' })).stats().sources, 2, 'imported once')

  const bad = path.join(root, 'bad')
  await mkdir(bad, { mode: 0o700 })
  const tampered = envelope(sources).replace('written before', 'tampered task')
  await writeFile(path.join(bad, 'task-sources.json'), tampered, { mode: 0o600 })
  await assert.rejects(openTaskSourceRegistry({ directory: bad, getOwnerKey: () => 'owner-hash-A' }), { code: 'E_TASK_SOURCES_CORRUPT' })
  assert.equal(await readFile(path.join(bad, 'task-sources.json'), 'utf8'), tampered, 'a corrupt file is left for inspection')
})

test('a written gate answer is kept bound to its gate, Board and owner; secret-looking text is refused and never kept', async t => {
  const { looksSecret, openTaskSourceRegistry } = await import('./egdesk-task-sources.mjs')
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'egdesk-answers-')), 'task-sources')
  const opened = []
  t.after(async () => { for (const registry of opened) registry.close(); await rm(path.dirname(directory), { recursive: true, force: true }) })
  let owner = 'owner-hash-A'
  const registry = await openTaskSourceRegistry({ directory, getOwnerKey: () => owner, maxAnswers: 2 })
  opened.push(registry)
  const gate = { boardId: 'board-1', graphId: 'graph-1', taskId: 'step', gateId: 'note' }
  const { textRef } = await registry.recordAnswer({ ...gate, text: '내일 오전 10시 이후로 잡아 주세요' })
  assert.match(textRef, /^task-answer-/)
  const reopened = await openTaskSourceRegistry({ directory, getOwnerKey: () => owner, maxAnswers: 2 })
  opened.push(reopened)
  assert.equal(reopened.answerText({ textRef, ...gate }), '내일 오전 10시 이후로 잡아 주세요')
  assert.throws(() => reopened.answerText({ textRef, ...gate, gateId: 'other' }), { code: 'TASK_INPUT_UNRESOLVED' })
  assert.throws(() => reopened.answerText({ textRef, ...gate, boardId: 'board-2' }), { code: 'TASK_INPUT_UNRESOLVED' })
  owner = 'owner-hash-B'
  assert.throws(() => reopened.answerText({ textRef, ...gate }), { code: 'TASK_INPUT_UNRESOLVED' })
  owner = 'owner-hash-A'
  for (const text of ['password: hunter2', '비밀번호: 1234abcd', 'sk-proj-abcdefghijklmnop', 'AKIAABCDEFGHIJKLMNOP', '4111 1111 1111 1111', '900101-1234567',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'token=abc123def456']) {
    assert.equal(looksSecret(text), true, text)
    await assert.rejects(reopened.recordAnswer({ ...gate, text }), { code: 'TASK_GATE_ANSWER_PRIVATE' }, text)
  }
  for (const text of ['빠른 길로 가 주세요', 'https://github.com/org/repo/pull/12', '2026-10-25 오전 9시', '메일은 team@example.com 으로']) assert.equal(looksSecret(text), false, text)
  await assert.rejects(reopened.recordAnswer({ ...gate, text: 'x'.repeat(501) }), { code: 'TASK_GATE_ANSWER' })
  assert.equal(reopened.stats().answers, 1, 'refused answers are not kept')
  await reopened.recordAnswer({ ...gate, text: 'second' })
  await reopened.recordAnswer({ ...gate, text: 'third' })
  assert.throws(() => reopened.answerText({ textRef, ...gate }), { code: 'TASK_INPUT_UNRESOLVED' }, 'the oldest answer is dropped past the bound')
})

test('child-load witness excludes past, unrelated, merely navigated and query-dependent destinations',async t=>{
  const {runtime}=await bridge(t), url='https://example.org/windows/new'
  const emit=(openerCardId,path,topic='browser.loaded')=>runtime.bus.publish({owner:'egdesk-local',topic,payload:{cardId:'child',openerCardId,origin:'https://example.org',path}})
  emit('parent','/windows/new');const check=runtime.watchPopupLoad('parent',url)
  emit('other','/windows/new');emit('parent','/else');emit('parent','/windows/new','browser.navigated');assert.equal(check(),false)
  emit('parent','/windows/new');assert.equal(check(),true);assert.equal(runtime.watchPopupLoad('parent',url+'?q=1'),null)
})

test('workflow shutdown drains accepted events, including synchronous stop receipts, before wiki teardown', async t => {
  const { readFile } = await import('node:fs/promises')
  const { EventEmitter } = await import('node:events')
  const { runInNewContext } = await import('node:vm')
  const { createAgentWikiRuntime } = await import('./agent-wiki-runtime.mjs')
  const { TerminalSessionRegistry } = await import('./terminal-sessions.mjs')
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-workflow-close-'))
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const workflow = await openWorkflowRuntime({ dataDir, chat, port: 0, ensureAuth: async () => assert.fail('no login'), getOwnerKey: () => null })
  const wiki = createAgentWikiRuntime({ dataDir })
  t.after(async () => { await workflow.close(); wiki.close(); await rm(dataDir, { recursive: true, force: true }) })
  assert.equal(workflow.snapshot().tasks, 'ready')
  const owner = 'egdesk-local'
  wiki.attachWorkflowEventBus(workflow.bus, { owner })
  const terminalRegistry = new TerminalSessionRegistry({ onExit: receipt => workflow.publishTerminalExit(receipt) })
  const terminal = new EventEmitter()
  terminal.kill = () => terminal.emit('exit', 0, null)
  terminalRegistry.register({ id: 'synthetic-term', usePty: false, process: terminal })
  // Only the bounded shutdown block runs. No server, socket, process or engine is started.
  const source = await readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const shutdown = source.slice(source.indexOf('let shuttingDown = false'), source.indexOf("process.on('exit', () => {", source.indexOf('let shuttingDown = false')))
  const signals = new Map(), exits = []
  const stub = { close() {}, dispose() {} }
  runInNewContext(shutdown, {
    workflow, agentWikiRuntime: wiki, terminalRegistry, process: { env: {}, on: (name, fn) => signals.set(name, fn), exit: code => exits.push(code) },
    boardAgentAsk: stub, pendingFileRoots: new Map(), acceptingFileRoots: true, detachContextServices() {}, bridgeServer: stub,
    localCapacity: stub, systemResourceMonitor: stub, localFiles: stub, codexEngine: stub, claudeEngine: stub,
    chatStore: null, profileStore: null, deskStore: null, ontologyStore: null,
  })
  for (const name of ['a', 'b', 'c']) {
    assert.ok(workflow.bus.publish({ owner, topic: 'file.changed', payload: { rootId: 'docs', change: 'change', relativePath: name } }))
  }
  workflow.bus.publish({ owner: 'other', topic: 'terminal.exit', payload: { sessionId: 'foreign', exitCode: 0 } })
  await Promise.all([signals.get('SIGTERM')(), signals.get('SIGINT')()])
  assert.deepEqual(exits, [0])
  assert.equal(workflow.bus.stats().seq, 5)
  assert.equal(workflow.bus.stats().subscribers, 0)
  assert.equal(wiki.getOpenStoreCount(), 0)
  const reopened = createAgentWikiRuntime({ dataDir })
  try {
    assert.deepEqual(reopened.listIndex().items.map(item => item.sourceRef).sort(),
      ['file://docs/a', 'file://docs/b', 'file://docs/c', 'terminal://synthetic-term'])
  } finally { reopened.close() }
})

async function postDuringShutdown(workflow, url, body, pendingBody = null) {
  const req = {
    method: 'POST', url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:0', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (pendingBody) { pendingBody.entered.resolve(); await pendingBody.resume.promise }
      yield Buffer.from(JSON.stringify(body))
    },
  }
  const res = { setHeader() {}, writeHead(status) { this.status = status }, end(text) { this.body = JSON.parse(text) } }
  assert.equal(await workflow.handle(req, res, new URL(url, 'http://127.0.0.1:0')), true)
  return res.status
}

test('task source registration keeps its original owner across body and auth waits, but permits first sign-in', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-source-owner-'))
  let account = null, refresh = () => {}
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const options = { dataDir, port: 0, chat, getOwnerKey: () => account, ensureAuth: async () => { await Promise.resolve(); refresh() } }
  const wf = await openWorkflowRuntime(options)
  t.after(async () => { await wf.close(); await rm(dataDir, { recursive: true, force: true }) })
  const change = next => { account = next; wf.observeAuth({ signedIn: !!account, accountKey: account }) }
  const post = wait => postDuringShutdown(wf, '/task-sources', { boardId: 'board-A', message: 'synthetic input' }, wait)
  refresh = () => change('A')
  assert.equal(await post(), 201, 'first identified by authentication')
  assert.equal(await post(), 201, 'same account')
  refresh = () => { account = 'B' }
  assert.equal(await post(), 403, 'changed owner even without an event')
  change('A')
  refresh = () => { change('B'); change('A') }
  assert.equal(await post(), 403, 'observed account change and return')
  refresh = () => {}
  const wait = { entered: Promise.withResolvers(), resume: Promise.withResolvers() }
  const pending = post(wait)
  await wait.entered.promise
  change('B'); wait.resume.resolve()
  assert.equal(await pending, 403, 'default account changed while the body was read')
  await wf.close()
  const reopened = await openWorkflowRuntime(options)
  try { assert.equal(reopened.sources.stats().sources, 2) } finally { await reopened.close() }
})

test('task source registration checks only its Board profile while authenticating the room', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-source-profile-'))
  const slot = 'codex-abcdef01', room = { conversationId: 'conv-work', clientThreadId: 'room-work' }
  let account = 'A', profile = 'work', refresh
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const wf = await openWorkflowRuntime({ dataDir, port: 0, chat, getOwnerKey: () => account,
    roomSlotOf: origin => origin.conversationId === room.conversationId ? slot : undefined, roomKeyed: () => true,
    ownerKeyFor: id => id === slot ? profile : null, ensureAuth: async hints => { assert.deepEqual(hints, room); refresh() } })
  t.after(async () => { await wf.close(); await rm(dataDir, { recursive: true, force: true }) })
  const plan = await wf.plans.propose({ run: { ...room, runId: 'run-work', engine: { id: 'codex', engineProfileId: slot } },
    args: { title: 'Plan', tasks: [{ taskId: 'one', title: 'One', instructions: 'First step', dependsOn: [] }] } })
  const post = () => postDuringShutdown(wf, '/task-sources', { boardId: plan.boardId, message: 'synthetic input' })
  refresh = () => { account = 'B'; wf.observeAuth({ signedIn: true, accountKey: account }) }
  assert.equal(await post(), 201, 'default change does not affect this room')
  refresh = () => { profile = 'other' }
  assert.equal(await post(), 403, 'different account in the room')
  assert.equal(wf.sources.stats().sources, 2, 'only the original step and the same-profile input')
})

test('workflow shutdown closes the task store independently, refusing new and delayed approval, cancel and source requests', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-task-close-'))
  const auth = Promise.withResolvers(), entered = Promise.withResolvers(), drain = Promise.withResolvers()
  const body = { entered: Promise.withResolvers(), resume: Promise.withResolvers() }
  let calls = 0
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const options = { dataDir, port: 0, chat, getOwnerKey: () => 'account-A', ensureAuth: () => { calls++; entered.resolve(); return auth.promise } }
  const wf = await openWorkflowRuntime(options)
  t.after(async () => { auth.resolve(); body.resume.resolve(); drain.resolve(); await wf.close(); await rm(dataDir, { recursive: true, force: true }) })
  const boardId = 'board-A', taskId = 'task-A'
  const scope = { graphId: 'graph-A', requestId: 'request-A', runId: 'run-A', parentTaskId: null, requestedBy: 'local-owner' }
  const { sourceRef } = await wf.sources.register({ boardId, message: 'initial input' })
  const graph = await wf.graph.submitGraph({ ...scope, tasks: [{ taskId, ownerId: 'agent-A', sourceRef, dependsOn: [], approvalRequired: true }] })
  await wf.adapter.registerGraph({ boardId, graph })
  await wf.graph.activateGraph(scope)
  await until(() => wf.adapter.getState(scope.graphId).approvals[0]?.status === 'pending')
  const decision = { boardId, scope, taskId, approvalId: wf.adapter.getState(scope.graphId).approvals[0].approvalId, decision: 'rejected' }
  const approval = postDuringShutdown(wf, '/tasks/approval', decision)
  const cancel = postDuringShutdown(wf, '/tasks/cancel', { boardId, scope }, body)
  await Promise.all([entered.promise, body.entered.promise])
  wf.bus.subscribe({ owner: 'egdesk-local' }, () => drain.promise)
  wf.publishTerminalExit({ sessionId: 'synthetic', exitCode: 0 })
  const closing = wf.close()
  await delay(10)
  const closed = wf.workflowStore.closed
  auth.resolve(); body.resume.resolve()
  const statuses = await Promise.all([approval, cancel, postDuringShutdown(wf, '/tasks/approval', decision),
    postDuringShutdown(wf, '/task-sources', { boardId, message: 'late' })])
  drain.resolve()
  await closing
  assert.deepEqual(statuses, [503, 503, 503, 503])
  assert.equal(closed, true)
  assert.equal(calls, 1)
  const reopened = await openWorkflowRuntime(options)
  try {
    assert.equal(reopened.adapter.getState(scope.graphId).approvals[0].status, 'pending')
    assert.equal(reopened.graph.getGraph(scope.graphId).tasks[0].status, 'approval-required')
    assert.equal(reopened.sources.stats().sources, 1)
  } finally { await reopened.close() }
})

test('workflow shutdown says how many events it could not hand over, and a slow observer never holds the task store open', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-drain-close-'))
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const wf = await openWorkflowRuntime({ dataDir, port: 0, chat, getOwnerKey: () => 'account-A', ensureAuth: async () => {} })
  t.after(async () => { await wf.close(); await rm(dataDir, { recursive: true, force: true }) })
  let elapsed = 0
  const lines = [], storeClosed = []
  t.mock.method(performance, 'now', () => elapsed)
  t.mock.method(console, 'error', line => { lines.push(String(line)) })
  wf.bus.subscribe({ owner: 'egdesk-local', topics: ['terminal.exit'] }, () => { storeClosed.push(wf.workflowStore.closed === true); elapsed += 1000 })
  for (let i = 0; i < 8; i++) wf.publishTerminalExit({ sessionId: `synthetic-${i}`, exitCode: 0 })
  await wf.close()
  assert.equal(storeClosed.length, 5)
  assert.equal(storeClosed.at(-1), true)
  assert.deepEqual(lines, ['[egdesk-codex-bridge] 3 workflow events were not handed over before shutdown'])
})

test('workflow shutdown cannot register an in-flight source under a switched account while the wiki drains', async t => {
  const { createAgentWikiRuntime } = await import('./agent-wiki-runtime.mjs')
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-source-close-'))
  const entered = Promise.withResolvers(), auth = Promise.withResolvers()
  let account = 'account-A'
  const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
  const options = { dataDir, port: 0, chat, getOwnerKey: () => account, ensureAuth: () => { entered.resolve(); return auth.promise } }
  const wf = await openWorkflowRuntime(options)
  const wiki = createAgentWikiRuntime({ dataDir })
  t.after(async () => { auth.resolve(); await wf.close(); wiki.close(); await rm(dataDir, { recursive: true, force: true }) })
  wiki.attachWorkflowEventBus(wf.bus)
  const source = postDuringShutdown(wf, '/task-sources', { boardId: 'board-A', message: 'account-A input' })
  await entered.promise
  for (let i = 0; i < 20; i++) wf.publishTerminalExit({ sessionId: `synthetic-${i}`, exitCode: 0 })
  const closing = wf.close()
  account = 'account-B'
  wf.observeAuth({ signedIn: true, accountKey: account })
  for (let i = 0; i < 8; i++) await Promise.resolve()
  auth.resolve()
  assert.equal(await source, 503)
  await closing
  assert.equal(wiki.listIndex().count, 20)
  const reopened = await openWorkflowRuntime(options)
  try { assert.equal(reopened.sources.stats().sources, 0) } finally { await reopened.close() }
})

for (const closeBoard of [false, true]) {
  test(`workflow shutdown lets an admitted ${closeBoard ? 'board' : 'graph'} cancellation finish after its fence commits`, async t => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-cancel-close-'))
    const chat = new CodexChatRuntime({ request: async () => assert.fail('no native calls'), respond() {}, verifyFile: async () => null, emit() {} })
    const options = { dataDir, port: 0, chat, getOwnerKey: () => 'account-A', ensureAuth: () => assert.fail('cancel does not authenticate') }
    const wf = await openWorkflowRuntime(options)
    t.after(async () => { await wf.close(); await rm(dataDir, { recursive: true, force: true }) })
    const boardId = 'board-A'
    const scope = { graphId: 'graph-A', requestId: 'request-A', runId: 'run-A', parentTaskId: null, requestedBy: 'local-owner' }
    const { sourceRef } = await wf.sources.register({ boardId, message: 'initial input' })
    const graph = await wf.graph.submitGraph({ ...scope, tasks: [{ taskId: 'task-A', ownerId: 'agent-A', sourceRef, dependsOn: [], approvalRequired: true }] })
    await wf.adapter.registerGraph({ boardId, graph })
    await wf.graph.activateGraph(scope)
    await until(() => wf.adapter.getState(scope.graphId).approvals[0]?.status === 'pending')
    let closing
    const off = wf.adapter.subscribe(() => {
      if (wf.adapter.getState(scope.graphId).fenced) closing ??= wf.close()
    })
    const status = await postDuringShutdown(wf, '/tasks/cancel', { boardId, scope, closeBoard })
    off()
    assert.ok(closing)
    await closing
    assert.equal(status, 202)
    assert.equal(await postDuringShutdown(wf, '/tasks/cancel', { boardId, scope }), 503)
    const reopened = await openWorkflowRuntime(options)
    try {
      const state = reopened.adapter.getState(scope.graphId)
      assert.equal(state.fenced, true)
      assert.equal(state.approvals[0].status, 'cancelled')
      assert.equal(reopened.graph.getGraph(scope.graphId).tasks[0].status, 'cancelled')
    } finally { await reopened.close() }
  })
}
