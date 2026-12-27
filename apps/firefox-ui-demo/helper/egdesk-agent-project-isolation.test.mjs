// Task 1 gate check: before building Agent-project rooms, verify that both
// '이번 연결 세션에서 허용' (acceptForSession / session-scoped approvals) and
// '이 대화에서 허용' (browser site approvals) stop at the room boundary for
// both Codex-shaped and Claude-shaped fake engines.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { BrowserToolTransport } from './codex-browser-tool-transport.mjs'
import { createPageToolsProvider } from './egdesk-page-tools.mjs'
import { createGateHookBroker } from './egdesk-gate-hook-broker.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { cardSiteRule } from './egdesk-card-site-rule.fixture.mjs'
import { OWNER as BROWSER_OWNER, pageWorld } from './egdesk-browser-live-runner.mjs'
import { GOOGLE_HOST, GOOGLE_PAGES, callTool, world as claudeBrowserWorld } from './egdesk-claude-browser-world.fixture.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const clone = value => JSON.parse(JSON.stringify(value))
const tick = () => new Promise(resolve => setImmediate(resolve))
const until = async (predicate, ms = 4000) => {
  const end = Date.now() + ms
  while (!predicate() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(predicate(), 'condition not reached in time')
}

function makeAgentProfile(t, engine = 'codex') {
  const dir = createPrivateQaTempDirectory('egdesk-iso-profile-')
  const profiles = openProfileStore({ dataDir: dir, ownerHash: 'local-desktop-test' })
  t.after(() => { profiles.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const draft = profiles.createDraft({
    name: '지안',
    avatar: { kind: 'initial', value: '지' },
    role: '견적·발주',
    personality: { tone: 'concise' },
    expertise: [],
    instructions: '짧게 답한다.',
    model: { engine },
  })
  profiles.activate(draft.id, 1, null)
  return { profiles, agentId: draft.id }
}

const claudePermission = (tool_name, input, extra = {}) => ({
  subtype: 'can_use_tool',
  tool_name,
  tool_use_id: `toolu-${Math.random().toString(36).slice(2, 8)}`,
  input,
  ...extra,
})

test('Claude shape: acceptForSession in room A never carries over to room B of the same Agent (Bash and Edit)', async t => {
  const { profiles, agentId } = makeAgentProfile(t, 'claude')
  const transports = [], requests = [], events = []
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({
      installed: true, version: '2.1.300', versionStatus: 'untested',
      auth: { status: 'signedIn', method: 'claudeai', account: 'owner\x40example.com', label: 'Claude Max' },
    }),
    env: {}, defaultCwd: '/work', residentLimit: 4, resolveExecutable: () => '/fake/claude',
    createTransport: options => {
      const transport = {
        options, sent: [], replies: [], closed: false,
        async start() {},
        sendUserMessage(content) { this.sent.push(clone(content)) },
        respondControl(id, answer) { this.replies.push({ id, ...clone(answer) }); return true },
        info: () => ({ init: { billsApiKey: false } }),
        async interrupt() {},
        async close() { if (!this.closed) { this.closed = true; options.onExit() } },
        control(requestId, request) { return options.controlHandlers[request.subtype](request, { requestId }) },
      }
      transports.push(transport)
      return transport
    },
  })
  const codex = createCodexEngineAdapter({
    request: async method => { throw new Error(`unexpected codex call: ${method}`) },
    respond: () => false,
  })
  const chat = new CodexChatRuntime({
    engines: [codex, claude], profiles, emit: event => events.push(event), verifyFile: async () => null,
  })
  const unsub = claude.subscribe({
    notification: (_, message) => chat.handleNotification(message),
    serverRequest: (_, message) => { requests.push(message); chat.handleServerRequest(message) },
    connection: (id, state) => chat.setConnection(id, state.ready, state),
  })
  claude.syncStatus()
  const drain = async () => { await chat.queue; await tick(); await chat.queue }
  t.after(async () => { unsub(); await claude.dispose(); await drain() })

  const runA = await chat.send({ message: '하늘테크 확인', engineId: 'claude', clientThreadId: 'room-panel', requestId: 'req-a', profileId: agentId, cwd: '/work/panel' })
  const runB = await chat.send({ message: '바다산업 확인', engineId: 'claude', clientThreadId: 'room-wiring', requestId: 'req-b', profileId: agentId, cwd: '/work/wiring' })
  assert.notEqual(runA.conversationId, runB.conversationId)
  assert.equal(transports.length, 2)
  const [transportA, transportB] = transports
  assert.notEqual(transportA, transportB)

  // Room A gets session approval for Bash `ls` and Edit `note.txt`.
  transportA.control('perm-a-bash', claudePermission('Bash', { command: 'ls' }, {
    permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'userSettings' }],
  }))
  transportA.control('perm-a-edit', claudePermission('Edit', { file_path: '/work/panel/note.txt', old_string: 'a', new_string: 'b' }, {
    permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Edit', ruleContent: '/note.txt' }], destination: 'userSettings' }],
  }))
  await drain()

  const stateA = chat.runs.get(`${runA.conversationId}/${runA.runId}`)
  const stateB = chat.runs.get(`${runB.conversationId}/${runB.runId}`)
  assert.equal(stateA.pendingApprovals.length, 2)
  assert.equal(stateB.pendingApprovals.length, 0)
  for (const approval of stateA.pendingApprovals) {
    assert.ok(approval.choices.includes('acceptForSession'))
    // Cross-room approval reply with room B's ids is rejected.
    await assert.rejects(chat.replyApproval({ ...runB, approvalId: approval.approvalId, decision: 'acceptForSession' }), { code: 'STALE_APPROVAL' })
    await chat.replyApproval({ ...runA, approvalId: approval.approvalId, decision: 'acceptForSession' })
  }
  assert.equal(transportA.replies.length, 2)
  assert.equal(transportA.replies[0].write.response.response.behavior, 'allow')
  assert.equal(transportA.replies[0].write.response.response.updatedPermissions[0].destination, 'session')
  assert.equal(transportA.replies[1].write.response.response.behavior, 'allow')
  assert.equal(transportA.replies[1].write.response.response.updatedPermissions[0].destination, 'session')
  assert.equal(transportB.replies.length, 0, 'room A session grants never reach room B transport')

  // Room B asks for the exact same Bash `ls` and Edit: must still pause for approval and receive no automatic grant.
  transportB.control('perm-b-bash', claudePermission('Bash', { command: 'ls' }, {
    permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'ls' }], destination: 'userSettings' }],
  }))
  transportB.control('perm-b-edit', claudePermission('Edit', { file_path: '/work/wiring/note.txt', old_string: 'a', new_string: 'b' }, {
    permission_suggestions: [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Edit', ruleContent: '/note.txt' }], destination: 'userSettings' }],
  }))
  await drain()
  assert.equal(stateB.pendingApprovals.length, 2)
  assert.equal(stateB.pendingApprovals[0].status, 'pending')
  assert.equal(stateB.pendingApprovals[1].status, 'pending')
  assert.equal(transportB.replies.length, 0, 'room B stays pending until explicitly answered')

  // Declining room B sends deny ONLY to room B.
  for (const approval of stateB.pendingApprovals) {
    await chat.replyApproval({ ...runB, approvalId: approval.approvalId, decision: 'decline' })
  }
  assert.equal(transportB.replies.length, 2)
  assert.deepEqual(transportB.replies.map(r => r.write.response.response.behavior), ['deny', 'deny'])
  assert.equal(transportA.replies.length, 2)
})

test('Codex shape: acceptForSession is not offered/refused, and session-scoped grantRoot in room A never carries over to room B', async t => {
  const { profiles, agentId } = makeAgentProfile(t, 'codex')
  const calls = [], replies = []
  let seq = 0
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      calls.push({ method, params })
      if (method === 'thread/start') return { thread: { id: `codex-thread-${++seq}` }, cwd: params.cwd || '/work' }
      if (method === 'turn/start') return { turn: { id: `codex-turn-${++seq}`, status: 'inProgress', items: [] } }
      throw new Error(`unexpected method: ${method}`)
    },
    respond: (...args) => { replies.push(args); return true },
  })
  const chat = new CodexChatRuntime({ engines: [codex], profiles, verifyFile: async () => null })
  chat.setConnection('codex', true)

  const runA = await chat.send({ message: '하늘테크 확인', engineId: 'codex', clientThreadId: 'room-panel', requestId: 'req-a', profileId: agentId, cwd: '/work/panel' })
  const runB = await chat.send({ message: '바다산업 확인', engineId: 'codex', clientThreadId: 'room-wiring', requestId: 'req-b', profileId: agentId, cwd: '/work/wiring' })
  assert.notEqual(runA.conversationId, runB.conversationId)

  // 1) Codex command approval advertising acceptForSession: runtime strips acceptForSession and refuses it.
  await chat.handleServerRequest({
    id: 'codex-cmd-a', method: 'item/commandExecution/requestApproval',
    params: { threadId: runA.conversationId, turnId: runA.runId, itemId: 'cmd-a', command: 'npm test', cwd: '/work/panel', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] },
  })
  const stateA = chat.runs.get(`${runA.conversationId}/${runA.runId}`)
  const stateB = chat.runs.get(`${runB.conversationId}/${runB.runId}`)
  assert.deepEqual(stateA.pendingApprovals[0].choices, ['accept', 'decline', 'cancel'])
  await assert.rejects(chat.replyApproval({ ...runA, approvalId: stateA.pendingApprovals[0].approvalId, decision: 'acceptForSession' }), { code: 'INVALID_DECISION' })

  // 2) Codex fileChange approval with session-scoped grantRoot on room A.
  await chat.handleServerRequest({
    id: 'codex-file-a', method: 'item/fileChange/requestApproval',
    params: { threadId: runA.conversationId, turnId: runA.runId, itemId: 'file-a', grantRoot: '/work/panel', changes: [{ path: '/work/panel/a.txt', kind: { type: 'update' } }] },
  })
  const fileApprovalA = stateA.pendingApprovals.at(-1)
  assert.equal(fileApprovalA.scope, 'session')
  await assert.rejects(chat.replyApproval({ ...runB, approvalId: fileApprovalA.approvalId, decision: 'accept' }), { code: 'STALE_APPROVAL' })
  await chat.replyApproval({ ...runA, approvalId: fileApprovalA.approvalId, decision: 'accept' })
  assert.deepEqual(replies, [['codex-file-a', { decision: 'accept' }]])

  // 3) Room B requests fileChange (and command) approval: still pending, no automatic reply, independent decline.
  await chat.handleServerRequest({
    id: 'codex-file-b', method: 'item/fileChange/requestApproval',
    params: { threadId: runB.conversationId, turnId: runB.runId, itemId: 'file-b', grantRoot: '/work/wiring', changes: [{ path: '/work/wiring/b.txt', kind: { type: 'update' } }] },
  })
  await chat.handleServerRequest({
    id: 'codex-cmd-b', method: 'item/commandExecution/requestApproval',
    params: { threadId: runB.conversationId, turnId: runB.runId, itemId: 'cmd-b', command: 'npm test', cwd: '/work/wiring', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] },
  })
  assert.equal(stateB.pendingApprovals.length, 2)
  assert.deepEqual(stateB.pendingApprovals.map(item => item.status), ['pending', 'pending'])
  assert.deepEqual(stateB.pendingApprovals[1].choices, ['accept', 'decline', 'cancel'])
  assert.equal(replies.length, 1, 'no automatic reply for room B')
  await chat.replyApproval({ ...runB, approvalId: stateB.pendingApprovals[0].approvalId, decision: 'decline' })
  assert.deepEqual(replies.at(-1), ['codex-file-b', { decision: 'decline' }])
})

test('own-tools approval ledger: approving a command in room A never approves it in room B', async () => {
  const ledger = createGateHookBroker({ mode: () => 'on', home: '/home/synthetic' })
  ledger.turnStarted({ conversationId: 'conv-a', turnId: 'turn-a-1' })
  const first = await ledger.check({ sessionId: 'conv-a', turnId: 'turn-a-1', cwd: '/work/panel', command: 'git push --force origin main' })
  assert.equal(first.decision, 'deny')
  ledger.turnEnded({ turnId: 'turn-a-1', completed: true, said: 'git push --force origin main을 실행할까요?' })
  const ask = ledger.heldAsk('conv-a')
  assert.ok(ask?.id)
  const read = await ledger.readReply({ conversationId: 'conv-a', reply: '네', press: { askId: ask.id, decision: 'accept' } })
  assert.equal(read.approved, true)

  // Room B starts a turn with the exact same command (even same cwd): must still deny!
  ledger.turnStarted({ conversationId: 'conv-b', turnId: 'turn-b-1' })
  const roomB = await ledger.check({ sessionId: 'conv-b', turnId: 'turn-b-1', cwd: '/work/panel', command: 'git push --force origin main' })
  assert.equal(roomB.decision, 'deny', 'room A approval never carries into room B')
  assert.equal(ledger.awaitingReply('conv-b'), false)
})

test('Claude shape: browser site approval ("이 대화에서 허용") in room A never carries over to room B of the same Agent', async t => {
  const answersByRoom = { 'room-panel': 'allowed', 'room-wiring': 'refused' }
  const askedRooms = []
  let activeRule = null
  const w = claudeBrowserWorld(t, {
    host: GOOGLE_HOST, pages: GOOGLE_PAGES, start: '/', hold: true, init: 'real', realTransport: true, cardSites: 'window',
    siteAnswer: async site => {
      askedRooms.push(site)
      return askedRooms.length === 1 ? answersByRoom['room-panel'] : answersByRoom['room-wiring']
    },
  })
  const makeSelection = threadId => [{
    id: `source-${threadId}`, kind: 'browser', selectedByUser: true, browserToolPermission: 'interact',
    browserToolSelection: { token: `tok-${threadId}-${Math.random()}`, threadId },
    browserToolIdentity: { cardEpoch: 'epoch', userContextId: 0, engineAccountKey: BROWSER_OWNER, authorityEpoch: 1 },
    sourceRef: { viewId: 'card', profileId: 'synthetic', accountId: '', uri: `https://${GOOGLE_HOST}/` },
  }]

  // Room A allows about.google and follows the link.
  const sentA = await w.browserSend('Google 정보 눌러줘', { clientThreadId: 'room-panel', selectedSources: makeSelection('room-panel') })
  await w.drain()
  await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  const pressedA = await callTool(w, 'egdesk_card_press', { ref: 'about' })
  assert.deepEqual([pressedA.status, pressedA.via], ['pressed', 'site'])
  w.transports.at(-1).finish()
  await w.settled(sentA)

  // Reset card back to Google home for Room B.
  w.pw.go('/')
  const navCountBeforeB = w.pw.state.acts.filter(act => act.type === 'navigate').length

  // Room B cannot reuse Room A's browser selection token.
  await assert.rejects(
    w.browserSend('Google 정보', { clientThreadId: 'room-wiring', selectedSources: makeSelection('room-panel') }),
    { code: 'INVALID_BROWSER_SELECTION' },
  )

  // Room B starts on the same Card with its own selection: direct navigate to about.google is refused,
  // and pressing the link MUST trigger a fresh site question (which is refused -> no navigation).
  const sentB = await w.browserSend('Google 정보 눌러줘', { clientThreadId: 'room-wiring', selectedSources: makeSelection('room-wiring') })
  await w.drain()
  const observedB = await callTool(w, 'egdesk_browser_observe', { cardId: 'card' })
  assert.equal(observedB.status, 'observed')
  const directNavB = await callTool(w, 'egdesk_browser_navigate', {
    cardId: 'card', observationId: observedB.observationId, expectedRevision: observedB.snapshot.revision,
    url: 'https://about.google/?fg=1&utm_source=hp',
  })
  assert.equal(directNavB.error?.code || directNavB.code, 'BROWSER_NAVIGATE_OUT_OF_SCOPE', JSON.stringify(directNavB))

  await callTool(w, 'egdesk_card_read', { mode: 'structure' })
  const pressedB = await callTool(w, 'egdesk_card_press', { ref: 'about' })
  assert.deepEqual([pressedB.status, pressedB.code, pressedB.site], ['not_done', 'BROWSER_NAVIGATE_OUT_OF_SCOPE', 'site-refused'])
  assert.equal(w.siteQuestions.length, 2, 'room B asked its own site question instead of inheriting room A')
  assert.equal(w.pw.state.acts.filter(act => act.type === 'navigate').length, navCountBeforeB, 'room B performed no offsite navigation')
  w.transports.at(-1).finish()
  await w.settled(sentB)

  // Overlay's own cardSiteRule directly: room A site set never leaks to room B.
  activeRule = cardSiteRule()
  activeRule.browserToolThreadSiteSet('room-panel').add('about.google')
  assert.equal(activeRule.browserToolNavigationAllowed('room-panel', 'https://about.google/', `https://${GOOGLE_HOST}/`).allowed, true)
  assert.deepEqual(activeRule.browserToolNavigationAllowed('room-wiring', 'https://about.google/', `https://${GOOGLE_HOST}/`), { allowed: false, reason: 'outside-site', host: 'about.google' })
  assert.deepEqual(activeRule.browserToolNavigationPolicy('room-wiring').allow, [])
})

test('Codex shape: browser site approval ("이 대화에서 허용") in room A never carries over to room B of the same Agent', async t => {
  const { profiles, agentId } = makeAgentProfile(t, 'codex')
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-iso-codex-browser-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const store = openChatStore({ dataDir: path.join(base, 'chat'), ownerScope: 'codex-iso' })
  t.after(() => store.close())

  const pw = pageWorld('x', GOOGLE_HOST, 'card', { pages: GOOGLE_PAGES() })
  pw.go('/')
  const rule = cardSiteRule()
  const askedByRoom = []
  const send0 = pw.transport.sendToUi.bind(pw.transport)
  pw.transport.sendToUi = async request => {
    if (request.kind === 'allow-site') {
      const known = rule.browserToolThreadSiteSet(request.clientThreadId)
      if (known.has(request.site)) {
        return { requestId: request.requestId, status: 'site-allowed', site: request.site, navigationPolicy: rule.browserToolNavigationPolicy(request.clientThreadId), timing: {} }
      }
      askedByRoom.push({ room: request.clientThreadId, site: request.site })
      const allow = request.clientThreadId === 'room-panel'
      if (allow) known.add(request.site)
      return {
        requestId: request.requestId, status: allow ? 'site-allowed' : 'site-refused', site: request.site,
        navigationPolicy: rule.browserToolNavigationPolicy(request.clientThreadId), timing: {},
      }
    }
    if (request.kind === 'act' && request.action.type === 'navigate' && request.guard?.navigationScope === 'allowed-site') {
      const decision = rule.browserToolNavigationAllowed(request.clientThreadId, request.action.url, request.guard.url)
      if (!decision?.allowed) {
        return { requestId: request.requestId, status: 'rejected', error: `Browser navigation is outside the allowed sites [${decision?.reason || 'blocked'}]`, dispatchPhase: 'not-dispatched', timing: {} }
      }
      pw.state.pages[`offsite:${request.action.url}`] ||= { text: ['외부 사이트'], elements: [] }
    }
    return send0(request)
  }

  const realTransport = new BrowserToolTransport({ getOwnerKey: () => BROWSER_OWNER })
  const uiId = realTransport.registerClient({
    chatProtocol: 2, closed: false,
    send(frame) {
      const data = JSON.parse(/data: (.*)\n/.exec(frame)[1])
      setImmediate(async () => {
        const response = await pw.transport.sendToUi(data)
        realTransport.receive(uiId, { ...response, requestId: data.requestId })
      })
      return true
    },
  })
  const browser = createCodexBrowserToolProvider({ transport: realTransport, getOwnerKey: () => BROWSER_OWNER, schemaReady: () => true })
  const page = createPageToolsProvider({ mode: () => 'on', browser: { dispatch: (run, event) => browser.dispatch(run, event) } })

  const toolReplies = new Map()
  let seq = 0
  const codex = createCodexEngineAdapter({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: `codex-b-${++seq}` }, cwd: '/work', sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
      if (method === 'turn/start') return { turn: { id: `codex-bt-${++seq}`, status: 'inProgress', items: [] } }
      if (method === 'config/read') return { config: { developer_instructions: '' }, layers: [] }
      if (method === 'experimentalFeature/list') return { data: ['browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: false, stage: 'stable' })), nextCursor: null }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      throw new Error(`unexpected codex call: ${method}`)
    },
    respond: (rpcId, result) => { toolReplies.set(rpcId, result); return true },
  })
  const events = []
  const chat = new CodexChatRuntime({
    engines: [codex], profiles, store, requireStore: true, getOwnerKey: () => BROWSER_OWNER,
    qaReady: () => true, toolProviders: [browser, page], emit: event => events.push(event), verifyFile: async () => null,
  })
  chat.setConnection('codex', true)

  const makeSelection = threadId => [{
    id: `source-${threadId}`, kind: 'browser', selectedByUser: true, browserToolPermission: 'interact',
    browserToolSelection: { token: `tok-${threadId}-${Math.random()}`, threadId },
    browserToolIdentity: { cardEpoch: 'epoch', userContextId: 0, engineAccountKey: BROWSER_OWNER, authorityEpoch: 1 },
    sourceRef: { viewId: 'card', profileId: 'synthetic', accountId: '', uri: `https://${GOOGLE_HOST}/` },
  }]
  const callCodexTool = async (run, tool, args) => {
    const rpcId = `call-${++seq}`
    await chat.handleServerRequest({
      id: rpcId, method: 'item/tool/call',
      params: { threadId: run.conversationId, turnId: run.runId, callId: rpcId, tool, arguments: args },
    })
    await until(() => toolReplies.has(rpcId))
    const raw = toolReplies.get(rpcId)
    return JSON.parse(raw?.contentItems?.[0]?.text ?? 'null')
  }
  const finish = run => chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })

  // Room A allows about.google and navigates there.
  const runA = await chat.send({
    message: 'Google 정보 열어줘', engineId: 'codex', clientThreadId: 'room-panel', requestId: 'req-ca',
    profileId: agentId, executionPolicy: { mode: 'browserBounded' }, browserTransportId: uiId, selectedSources: makeSelection('room-panel'),
  })
  const siteA = await callCodexTool(runA, 'egdesk_browser_request_site', { cardId: 'card', site: 'about.google' })
  assert.equal(siteA.status, 'site-allowed')
  const obsA = await callCodexTool(runA, 'egdesk_browser_observe', { cardId: 'card' })
  const navA = await callCodexTool(runA, 'egdesk_browser_navigate', {
    cardId: 'card', observationId: obsA.observationId, expectedRevision: obsA.snapshot.revision,
    url: 'https://about.google/?fg=1&utm_source=hp',
  })
  assert.equal(navA.error, undefined, JSON.stringify(navA))
  assert.equal(navA.navigationScope, 'allowed-site')
  await finish(runA)

  // Reset card to Google home for Room B.
  pw.go('/')
  await assert.rejects(
    chat.send({
      message: 'Google 정보', engineId: 'codex', clientThreadId: 'room-wiring', requestId: 'req-cb-bad',
      profileId: agentId, executionPolicy: { mode: 'browserBounded' }, browserTransportId: uiId, selectedSources: makeSelection('room-panel'),
    }),
    { code: 'INVALID_BROWSER_SELECTION' },
  )

  const runB = await chat.send({
    message: 'Google 정보 열어줘', engineId: 'codex', clientThreadId: 'room-wiring', requestId: 'req-cb',
    profileId: agentId, executionPolicy: { mode: 'browserBounded' }, browserTransportId: uiId, selectedSources: makeSelection('room-wiring'),
  })
  const obsB = await callCodexTool(runB, 'egdesk_browser_observe', { cardId: 'card' })
  const navB = await callCodexTool(runB, 'egdesk_browser_navigate', {
    cardId: 'card', observationId: obsB.observationId, expectedRevision: obsB.snapshot.revision,
    url: 'https://about.google/?fg=1&utm_source=hp',
  })
  assert.equal(navB.error?.code, 'BROWSER_NAVIGATE_OUT_OF_SCOPE', JSON.stringify(navB))
  const siteB = await callCodexTool(runB, 'egdesk_browser_request_site', { cardId: 'card', site: 'about.google' })
  assert.equal(siteB.error?.code, 'BROWSER_TOOL_FAILED', JSON.stringify(siteB))
  const unverifiedSiteB = events.find(event => event.event === 'browser.tool.unverified' && event.conversationId === runB.conversationId && event.details?.action === 'request_site')
  assert.equal(unverifiedSiteB?.details?.status, 'site-refused')
  assert.deepEqual(askedByRoom, [{ room: 'room-panel', site: 'about.google' }, { room: 'room-wiring', site: 'about.google' }])
  const navBAgain = await callCodexTool(runB, 'egdesk_browser_navigate', {
    cardId: 'card', observationId: obsB.observationId, expectedRevision: obsB.snapshot.revision,
    url: 'https://about.google/?fg=1&utm_source=hp',
  })
  assert.equal(navBAgain.error?.code, 'BROWSER_NAVIGATE_OUT_OF_SCOPE', JSON.stringify(navBAgain))
  await finish(runB)
})
