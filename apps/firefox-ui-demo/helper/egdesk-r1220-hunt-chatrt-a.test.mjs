import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { CodexChatRuntime, computerElicitationRequest } from './codex-chat-runtime.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'

function makeClaudeAdapter({ startThread, startTurn, interruptTurn, respond = () => true, isReady = () => true, id = 'claude', profileId = 'claude-default' } = {}) {
  let n = 0
  return {
    id,
    describe: () => ({ id, profiles: [{ id: profileId, active: true }] }),
    capabilities: () => new Set(),
    isReady,
    refresh: async () => {},
    subscribe: () => () => {},
    models: () => [],
    ownerKey: () => `${id}-owner`,
    dispose: () => {},
    start: async () => {},
    startThread: startThread || (async () => ({ thread: { id: `${id}-t-${++n}` } })),
    resumeThread: async ({ threadId }) => ({ thread: { id: threadId, turns: [] } }),
    startTurn: startTurn || (async () => ({ turn: { id: `${id}-r-${n}`, status: 'inProgress', items: [] } })),
    interruptTurn: interruptTurn || (async () => ({})),
    releaseThread: async () => ({ status: 'unsubscribed' }),
    ensureReady: async () => {},
    respond,
    owns: () => false,
  }
}

test('FIX-1: computerElicitationRequest rejects negated onceWord values and non-array enumNames', () => {
  const persist = computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: {
        persist: { type: 'string', enum: ['disallow', 'allow_once', 'allow_always'] },
      },
      required: ['persist'],
    },
  })
  assert.equal(persist.answer[0].hidden, 'allow_once')

  const declineOnce = computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['decline_once', 'allow_once'] },
      },
      required: ['action'],
    },
  })
  assert.equal(declineOnce.card.fields[0].choice, 1)

  const disapprove = computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['disapprove', 'unacceptable', 'accept'] },
      },
      required: ['decision'],
    },
  })
  assert.equal(disapprove.card.fields[0].choice, 2)

  // camelCase positive option still matches
  const camel = computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: {
        persist: { type: 'string', enum: ['never', 'allowOnce', 'allowAlways'] },
      },
      required: ['persist'],
    },
  })
  assert.equal(camel.answer[0].hidden, 'allowOnce')

  // Non-array enumNames must be ignored instead of indexing string characters
  const badEnumNames = computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: {
        choice: { type: 'string', enum: ['a', 'b'], enumNames: 'xy' },
      },
    },
  })
  assert.deepEqual(badEnumNames.card.fields[0].options, [{ label: 'a' }, { label: 'b' }])
})

test('FIX-2a: interrupt on unknown run of non-Codex thread checks thread engine instead of Codex slot', async () => {
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => true })
  codex.ensureReady = async () => {}
  engines.register(codex)
  engines.register(makeClaudeAdapter())
  const chat = new CodexChatRuntime({ engines })
  chat.setConnection('codex', true)
  chat.setConnection('claude', true)
  chat.threadEngines.set('cl-1', 'claude')
  chat.threadEngineProfiles.set('cl-1', 'claude-default')

  await assert.rejects(
    chat.interrupt({ conversationId: 'cl-1', runId: 'missing-turn' }),
    error => error.code === 'RUN_NOT_FOUND' && error.httpStatus === 404,
  )
})

test('FIX-2b: concurrent interrupt deduplicates RPC/events and skips stop_requested if run completed first', async () => {
  const resolvers = []
  let interruptCalls = 0
  const events = []
  const chat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-int' } }
      if (method === 'turn/start') return { turn: { id: 'tu-int', status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt') {
        interruptCalls++
        return new Promise(resolve => resolvers.push(resolve))
      }
      return {}
    },
    respond: () => true,
    emit: event => events.push({ event: event.event, status: event.details?.status }),
  })
  chat.setConnection(true)
  const sent = await chat.send({ message: 'hi', clientThreadId: 'ct-int' })
  const p1 = chat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  const p2 = chat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  await chat.handleNotification({
    method: 'turn/completed',
    params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'completed', items: [] } },
  }, 'codex')
  for (const resolve of resolvers) resolve({})
  const [r1, r2] = await Promise.all([p1, p2])

  assert.equal(interruptCalls, 1)
  assert.equal(r1.alreadyTerminal, true)
  assert.equal(r2.alreadyTerminal, true)
  assert.equal(events.filter(e => e.event === 'run.stop_requested').length, 0)
  assert.equal(chat.runs.get(`${sent.conversationId}/${sent.runId}`).stopRequested, false)
})

test('FIX-3: postedInstead and stoppedCommands survive pre-start failure and reach next successful turn', async () => {
  let wsCall = 0
  const turnStarts = []
  const chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 'th-p3', cwd: '/tmp' } }
      if (method === 'turn/start') {
        turnStarts.push(params)
        return { turn: { id: `tu-p3-${turnStarts.length}`, status: 'inProgress', items: [] } }
      }
      return {}
    },
    respond: () => true,
    resolveProjectWorkspace: async () => {
      wsCall++
      if (wsCall === 2) {
        const err = new Error('changed')
        err.code = 'PROJECT_WORKSPACE_CHANGED'
        throw err
      }
      return { status: 'connected', source: 'request', projectId: 'p1', rootId: 'r1', absolutePath: '/tmp' }
    },
  })
  chat.setConnection(true)
  chat.postedInstead.set('ct-p3', { outcome: 'withheld', posted: null })
  chat.stoppedCommands.set('ct-p3', { command: 'sleep 10', reason: 'user', stoppedAt: 1000 })

  await assert.rejects(
    chat.send({ message: 'try 1', clientThreadId: 'ct-p3' }),
    error => error.code === 'PROJECT_WORKSPACE_CHANGED',
  )
  assert.equal(chat.postedInstead.has('ct-p3'), true)
  assert.equal(chat.stoppedCommands.has('ct-p3'), true)

  await chat.send({ message: 'try 2', clientThreadId: 'ct-p3' })
  assert.ok(turnStarts[0].additionalContext?.egdesk_posted_answer)
  assert.ok(turnStarts[0].additionalContext?.egdesk_stopped_command)
  assert.equal(chat.postedInstead.has('ct-p3'), false)
  assert.equal(chat.stoppedCommands.has('ct-p3'), false)
})

test('FIX-4: approvalId and userInputId stay distinct across non-Codex reconnects and concurrent engines', async () => {
  const engines = new EngineRegistry()
  engines.register(createCodexEngineAdapter({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'cx-t1' } }
      if (method === 'turn/start') return { turn: { id: 'cx-r1', status: 'inProgress', items: [] } }
      return {}
    },
    respond: () => true,
  }))
  engines.register(makeClaudeAdapter())
  const chat = new CodexChatRuntime({ engines })
  chat.setConnection('codex', true)
  chat.setConnection('claude', true)

  const cx = await chat.send({ message: 'codex hi', engineId: 'codex' })
  const cl1 = await chat.send({ message: 'claude hi 1', engineId: 'claude' })

  await chat.handleServerRequest({
    id: 1, method: 'item/commandExecution/requestApproval',
    params: { threadId: cx.conversationId, turnId: cx.runId, itemId: 'i-cx', command: 'echo cx' },
  }, 'codex')
  await chat.handleServerRequest({
    id: 1, method: 'item/commandExecution/requestApproval',
    params: { threadId: cl1.conversationId, turnId: cl1.runId, itemId: 'i-cl1', command: 'echo cl1' },
  }, 'claude')

  const cxApp = chat.runs.get(`${cx.conversationId}/${cx.runId}`).pendingApprovals
  const cl1App = chat.runs.get(`${cl1.conversationId}/${cl1.runId}`).pendingApprovals
  assert.equal(cxApp.length, 1)
  assert.equal(cl1App.length, 1)
  assert.notEqual(cxApp[0].approvalId, cl1App[0].approvalId)
  assert.equal(cl1App[0].approvalId.endsWith(':number:1'), true)

  // Reconnect Claude only; new rpcId 1 must not reuse cl1's approvalId or userInputId
  chat.setConnection('claude', false)
  chat.setConnection('claude', true)
  const cl2 = await chat.send({ message: 'claude hi 2', engineId: 'claude' })
  await chat.handleServerRequest({
    id: 1, method: 'item/commandExecution/requestApproval',
    params: { threadId: cl2.conversationId, turnId: cl2.runId, itemId: 'i-cl2', command: 'echo cl2' },
  }, 'claude')
  const cl2App = chat.runs.get(`${cl2.conversationId}/${cl2.runId}`).pendingApprovals
  assert.equal(cl2App.length, 1)
  assert.notEqual(cl1App[0].approvalId, cl2App[0].approvalId)

  await chat.handleServerRequest({
    id: 2, method: 'item/tool/requestUserInput',
    params: { threadId: cx.conversationId, turnId: cx.runId, itemId: 'q-cx', questions: [{ id: 'q1', header: 'H', question: 'Q?' }] },
  }, 'codex')
  await chat.handleServerRequest({
    id: 2, method: 'item/tool/requestUserInput',
    params: { threadId: cl2.conversationId, turnId: cl2.runId, itemId: 'q-cl', questions: [{ id: 'q1', header: 'H', question: 'Q?' }] },
  }, 'claude')
  const cxInput = chat.runs.get(`${cx.conversationId}/${cx.runId}`).pendingUserInputs
  const cl2Input = chat.runs.get(`${cl2.conversationId}/${cl2.runId}`).pendingUserInputs
  assert.equal(cxInput.length, 1)
  assert.equal(cl2Input.length, 1)
  assert.notEqual(cxInput[0].userInputId, cl2Input[0].userInputId)
  assert.equal(cxInput[0].userInputId.startsWith(`input:${chat.streamId}:`), true)
  assert.equal(cl2Input[0].userInputId.startsWith(`input:${chat.streamId}:`), true)
  assert.equal(cl2Input[0].userInputId.endsWith(':number:2'), true)
})

test('FIX-5: sendBoard generates distinct memberRequestId values for >200-char requestIds sharing a prefix', async () => {
  const sent = []
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => true,
    profiles: {
      runProfile: id => ({
        binding: { profileId: id, revision: 1, hash: `h-${id}` },
        developerInstructions: `You are ${id}`,
        model: null,
        toolCeiling: null,
      }),
    },
  })
  chat.setConnection(true)
  chat.send = async body => {
    sent.push(body.requestId)
    return { accepted: true, conversationId: `cid-${sent.length}`, runId: `rid-${sent.length}` }
  }
  const members = [
    { kind: 'user', role: 'owner' },
    { kind: 'agent', profileId: 'lead-a', label: 'Lead', role: 'admin' },
    { kind: 'agent', profileId: 'member-b', label: 'Bob', role: 'member' },
  ]
  const prefix = `req-${'a'.repeat(200)}`
  await chat.sendBoard({ clientThreadId: 'room-1', message: '@Bob first', members, leadProfileId: 'lead-a', requestId: `${prefix}-one` })
  await chat.sendBoard({ clientThreadId: 'room-1', message: '@Bob second', members, leadProfileId: 'lead-a', requestId: `${prefix}-two` })
  assert.equal(sent.length, 2)
  assert.notEqual(sent[0], sent[1])
  assert.ok(sent[0].length <= 300)
  assert.ok(sent[1].length <= 300)
})

test('FIX-6: sendBoard chain does not emit duplicate recipient entry when started run is absent from chat.runs', async () => {
  const prevBoard = process.env.EGDESK_CLAUDE_BOARD
  const prevPeers = process.env.EGDESK_CLAUDE_BOARD_PEERS
  process.env.EGDESK_CLAUDE_BOARD = 'on'
  process.env.EGDESK_CLAUDE_BOARD_PEERS = 'on'
  try {
    const engines = new EngineRegistry()
    engines.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => true }))
    engines.register(makeClaudeAdapter())
    const chat = new CodexChatRuntime({
      engines,
      profiles: {
        runProfile: id => ({
          binding: { profileId: id, revision: 1, hash: `h-${id}` },
          developerInstructions: `You are ${id}`,
          model: { engine: 'claude', modelId: null, effort: null, engineProfileId: null },
          toolCeiling: null,
        }),
      },
    })
    chat.setConnection('claude', true)
    let call = 0
    chat.send = async body => {
      call++
      return { accepted: true, duplicate: call === 1, conversationId: `cid-${body.profileId}`, runId: `rid-${call}` }
    }
    const members = [
      { kind: 'user', role: 'owner' },
      { kind: 'agent', profileId: 'agent-a', label: 'Alice', role: 'admin' },
      { kind: 'agent', profileId: 'agent-b', label: 'Bob', role: 'member' },
    ]
    const out = await chat.sendBoard({
      clientThreadId: 'room-c', engineId: 'claude', message: '@Alice @Bob hi', members, leadProfileId: 'agent-a',
    })
    assert.deepEqual(
      out.recipients.map(r => [r.profileId, r.status]),
      [['agent-a', 'started'], ['agent-b', 'started']],
    )
  } finally {
    if (prevBoard === undefined) delete process.env.EGDESK_CLAUDE_BOARD; else process.env.EGDESK_CLAUDE_BOARD = prevBoard
    if (prevPeers === undefined) delete process.env.EGDESK_CLAUDE_BOARD_PEERS; else process.env.EGDESK_CLAUDE_BOARD_PEERS = prevPeers
  }
})

test('FIX-7: enqueue treats reasoning summaryTextDelta as expendable and routes dropped RPC errors to inbound slot', async () => {
  const responses = []
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({
    request: async () => ({}),
    respond: () => true,
  })
  codex.respond = (id, res, err, slot) => { responses.push({ id, slot, err }); return true }
  engines.register(codex)
  const chat = new CodexChatRuntime({ engines })
  chat.setConnection(true)

  // Case A: buffer full of item/reasoning/summaryTextDelta evicts a reasoning delta on turn/completed
  const pendingA = { buffer: [] }
  chat.pendingStarts.set('th-buf-a', pendingA)
  await chat.enqueue({ method: 'item/started', threadId: 'th-buf-a', turnId: 'tu-1', item: { id: 'm-1', type: 'agentMessage', text: '' } })
  for (let i = 0; i < 511; i++) {
    await chat.enqueue({ method: 'item/reasoning/summaryTextDelta', threadId: 'th-buf-a', turnId: 'tu-1', itemId: 'r-1', delta: 'x' })
  }
  await chat.enqueue({ method: 'turn/completed', threadId: 'th-buf-a', turnId: 'tu-1', turn: { id: 'tu-1', status: 'completed', items: [] } })
  assert.equal(pendingA.buffer[0].method, 'item/started')
  assert.equal(pendingA.buffer.at(-1).method, 'turn/completed')

  // Case B: dropped approval on an unbound thread responds on event.inbound.slot
  const pendingB = { buffer: [] }
  chat.pendingStarts.set('th-buf-b', pendingB)
  await chat.enqueue({
    method: 'approval', rpcId: 'rpc-slot-1',
    inbound: { engineId: 'codex', slot: 'profile-b', epoch: 0, threadId: 'th-buf-b' },
    threadId: 'th-buf-b', turnId: 'tu-1',
  })
  for (let i = 0; i < 511; i++) {
    await chat.enqueue({ method: 'item/started', threadId: 'th-buf-b', turnId: 'tu-1', item: { id: `i-${i}`, type: 'agentMessage', text: '' } })
  }
  await chat.enqueue({ method: 'turn/completed', threadId: 'th-buf-b', turnId: 'tu-1', turn: { id: 'tu-1', status: 'completed', items: [] } })
  assert.equal(responses.length, 1)
  assert.equal(responses[0].id, 'rpc-slot-1')
  assert.equal(responses[0].slot, 'profile-b')
})

test('FIX-1-REV: computerElicitationRequest allowlist preserves baseline positive options and rejects every negative/unknown value and label', () => {
  const persist = prop => computerElicitationRequest({
    mode: 'form',
    serverName: 'cua_repl',
    message: 'Allow Codex to use Notes?',
    requestedSchema: {
      type: 'object',
      properties: { persist: prop },
      required: ['persist'],
    },
  })

  // Baseline positive options must stay accepted as hidden once answers
  for (const [value, label] of [
    ['allow_once_no_persist', undefined],
    ['allow_once_no_remember', undefined],
    ['allow_once_never_save', undefined],
    ['allow_once_dont_remember', undefined],
    ["allow_once_don't_remember", undefined],
    ['allow_once', 'Allow once'],
    ['allowOnce', 'Allow once'],
    ['once', 'Once'],
    ['accept', 'Accept'],
    ['accept_once', 'Accept once'],
    ['approve', 'Approve'],
    ['approve_once', 'Approve once'],
    ['allow_this_time', 'Allow this time'],
    ['allow_once', '이번만 허락'],
  ]) {
    const field = label
      ? { type: 'string', oneOf: [{ const: value, title: label }, { const: 'allow_always', title: 'Always allow' }] }
      : { type: 'string', enum: [value, 'allow_always'] }
    const out = persist(field)
    assert.equal(out.cancel, undefined, `positive option ${value} (${label}) must not cancel`)
    assert.equal(out.answer?.[0]?.hidden, value, `positive option ${value} (${label}) must be selected`)
  }

  // Negative, forbidden, and unknown options must never be selected
  for (const value of [
    'not_allow',
    'do_not_allow',
    'noAllow',
    'unapproved',
    'forbid_once',
    'unallow',
    'denied_once',
    'disallow',
    'disapprove',
    'unacceptable',
    'decline_once',
    'never_allow',
    'allow_never',
    'dont_allow',
    'reject_once',
    'allow_once_unknown',
  ]) {
    const withAllow = persist({ type: 'string', enum: [value, 'allow_once', 'allow_always'] })
    assert.equal(withAllow.answer?.[0]?.hidden, 'allow_once', `${value} must not beat allow_once`)
    const alone = persist({ type: 'string', enum: [value, 'allow_always'] })
    assert.deepEqual(alone, { cancel: 'unsupportedField' }, `${value} alone must cancel`)
  }

  // Negative oneOf title must block matching even when const is positive
  const negTitle = persist({
    type: 'string',
    oneOf: [
      { const: 'once', title: 'Deny once' },
      { const: 'allow_once', title: 'Allow once' },
    ],
  })
  assert.equal(negTitle.answer?.[0]?.hidden, 'allow_once')
})

test('FIX-2-REV: interrupt coalesces cancelRun, ignores unknown status after disconnect, and reads segment engineId', async () => {
  let cancelCalls = 0
  let resolveInterrupt
  const events = []
  const chat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-2rev' } }
      if (method === 'turn/start') return { turn: { id: 'tu-2rev', status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt') return new Promise(resolve => { resolveInterrupt = resolve })
      return {}
    },
    respond: () => true,
    emit: event => events.push({ event: event.event, status: event.details?.status }),
    toolProviders: [{ providerId: 'spy', cancelRun: () => { cancelCalls++ } }],
  })
  chat.setConnection(true)
  const sent = await chat.send({ message: 'hi', clientThreadId: 'ct-2rev' })
  const p1 = chat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  const p2 = chat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  chat.setConnection(false) // transitions live run.status to 'unknown'
  resolveInterrupt({})
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(cancelCalls, 1)
  assert.equal(r1.accepted, false)
  assert.equal(r2.accepted, false)
  assert.equal(r1.status, 'unknown')
  assert.equal(events.filter(e => e.event === 'run.stop_requested').length, 0)

  // Left thread segment with engineId='claude' must check Claude readiness, not Codex
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => true })
  codex.ensureReady = async () => {}
  engines.register(codex)
  engines.register(makeClaudeAdapter())
  const leftChat = new CodexChatRuntime({
    engines,
    store: { segmentOf: cid => cid === 'cl-left' ? { engineId: 'claude', engineProfileId: 'claude-default' } : null },
  })
  leftChat.setConnection('codex', true)
  leftChat.setConnection('claude', true)
  await assert.rejects(
    leftChat.interrupt({ conversationId: 'cl-left', runId: 'missing' }),
    error => error.code === 'RUN_NOT_FOUND' && error.httpStatus === 404,
  )
})

test('FIX-3-REV: dfLocal.finished preserves postedInstead/stoppedCommands and turn/start failure preserves carriedInRun', async () => {
  let turnStarts = 0
  const chatLocal = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-3d', cwd: '/private/tmp' } }
      if (method === 'turn/start') { turnStarts++; return { turn: { id: 'tu-3d', status: 'inProgress', items: [] } } }
      if (method === 'config/read') return { config: { mcp_servers: {} } }
      if (method === 'mcpServerStatus/list') return { data: [] }
      return {}
    },
    respond: () => true,
    ownTools: { mode: () => 'on', neutralFolder: () => '/private/tmp' },
  })
  chatLocal.setConnection(true)
  chatLocal.decisionFirstTry = async () => ({ finished: true, turnId: 'local-1', diag: { reason: 'local' } })
  chatLocal.postedInstead.set('ct-3d', { outcome: 'withheld', posted: null })
  chatLocal.stoppedCommands.set('ct-3d', { command: 'ls', reason: 'user', stoppedAt: 1 })
  await chatLocal.send({ message: 'run', clientThreadId: 'ct-3d', cwd: '/tmp' })
  assert.equal(turnStarts, 0)
  assert.equal(chatLocal.postedInstead.has('ct-3d'), true)
  assert.equal(chatLocal.stoppedCommands.has('ct-3d'), true)

  let attempt = 0
  const chatCarried = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-3b' } }
      if (method === 'turn/start') {
        attempt++
        if (attempt === 1) throw Object.assign(new Error('nope'), { code: -32000 })
        return { turn: { id: 'tu-3b', status: 'inProgress', items: [] } }
      }
      return {}
    },
    respond: () => true,
  })
  chatCarried.setConnection(true)
  chatCarried.carriedInRun.set('ct-3b', ['queued msg'])
  await assert.rejects(chatCarried.send({ message: 'try 1', clientThreadId: 'ct-3b' }))
  assert.deepEqual(chatCarried.carriedInRun.get('ct-3b'), ['queued msg'])
})

test('FIX-5-REV: boardMemberRequestId avoids cross-length collisions and keeps UTF-16 well-formed', async () => {
  const sent = []
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => true,
    profiles: {
      runProfile: id => ({
        binding: { profileId: id, revision: 1, hash: 'h' },
        developerInstructions: 'ok',
        model: null,
        toolCeiling: null,
      }),
    },
  })
  chat.setConnection(true)
  chat.send = async body => { sent.push(body.requestId); return { accepted: true, conversationId: 'c', runId: 'r' } }
  const members = [
    { kind: 'user', role: 'owner' },
    { kind: 'agent', profileId: 'lead-a', label: 'Lead', role: 'admin' },
    { kind: 'agent', profileId: 'member-b', label: 'Bob', role: 'member' },
  ]
  const longId = 'a'.repeat(201)
  const shortId = `${'a'.repeat(180)}~${createHash('sha256').update(longId).digest('hex').slice(0, 16)}`
  await chat.sendBoard({ clientThreadId: 'r1', message: '@Bob 1', members, leadProfileId: 'lead-a', requestId: longId })
  await chat.sendBoard({ clientThreadId: 'r1', message: '@Bob 2', members, leadProfileId: 'lead-a', requestId: shortId })
  assert.notEqual(sent[0], sent[1])

  const emojiId = `${'a'.repeat(179)}😀${'b'.repeat(24)}`
  await chat.sendBoard({ clientThreadId: 'r1', message: '@Bob 3', members, leadProfileId: 'lead-a', requestId: emojiId })
  assert.equal(sent[2].isWellFormed(), true)
})

test('FIX-7-REV: enqueue survives responder throw on eviction and continueBrowserRunTurn uses inbound.slot', async () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => { throw new Error('boom') } })
  chat.setConnection(true)
  const pending = { buffer: [{ method: 'approval', rpcId: 'r1', threadId: 't7', turnId: 'u7' }] }
  for (let i = 0; i < 511; i++) pending.buffer.push({ method: 'item/started', threadId: 't7', turnId: 'u7', item: { id: `i${i}`, type: 'agentMessage', text: '' } })
  chat.pendingStarts.set('t7', pending)
  await chat.enqueue({ method: 'turn/completed', threadId: 't7', turnId: 'u7', turn: { id: 'u7', status: 'completed', items: [] } })
  assert.equal(pending.buffer.some(e => e.method === 'turn/completed'), true)

  const slots = []
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => true })
  codex.ensureReady = async () => {}
  codex.isReady = () => true
  codex.respond = (id, res, err, slot) => { slots.push({ id, slot }); return true }
  codex.startTurn = async () => {
    const p = chat7.pendingStarts.get('t-hold')
    p.buffer.push({
      method: 'approval', rpcId: 'rpc-hold-1',
      inbound: { engineId: 'codex', slot: 'profile-b', epoch: 0, threadId: 'child-unbound', parentThreadId: 't-hold' },
      threadId: 'child-unbound', turnId: 'u-hold',
    })
    throw Object.assign(new Error('start failed'), { code: -32000 })
  }
  engines.register(codex)
  const chat7 = new CodexChatRuntime({ engines })
  chat7.setConnection(true)
  chat7.threadEngines.set('t-hold', 'codex')
  chat7.threadEngineProfiles.set('t-hold', 'profile-b')
  const run = { conversationId: 't-hold', runId: 'r-hold', answerId: 't-hold/r-hold', status: 'inProgress', activities: [], messages: [], artifacts: [], pendingApprovals: [], pendingUserInputs: [], subAgents: [], clientThreadId: 'ct-hold' }
  const hold = { phase: 'turn', epoch: 0, engine: codex, slot: 'profile-b', base: { threadId: 't-hold' } }
  chat7.runs.set(run.answerId, run)
  chat7.browserRunHolds.set(run, hold)
  await chat7.continueBrowserRunTurn(run, hold, { requestId: 'req-hold-1', message: 'resume', note: null })
  assert.equal(slots.length, 1)
  assert.equal(slots[0].id, 'rpc-hold-1')
  assert.equal(slots[0].slot, 'profile-b')
})

const persistField = prop => computerElicitationRequest({
  mode: 'form',
  serverName: 'cua_repl',
  message: 'Allow Codex to use Notes?',
  requestedSchema: {
    type: 'object',
    properties: { persist: prop },
    required: ['persist'],
  },
})

for (const [value, title] of [
  ['allow_once', 'Allow once for Notes'],
  ['once', 'Just this once'],
  ['allow_once', 'Allow once (do not remember)'],
  ['allow_once', 'Allow once.'],
  ['allow_once', 'Allow once (recommended)'],
]) {
  test(`FIX-1-REV2 (D1-1): descriptive label accepted (${value}, ${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: value, title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.equal(out.cancel, undefined)
    assert.equal(out.answer?.[0]?.hidden, value)
  })
}

for (const title of ['이번만 허락', '이번만 허용', '한번만 허락', '한 번만 허락', '한번만 허용', '한 번만 허용']) {
  test(`FIX-1-REV2 (D1-2): Korean label accepted (${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.equal(out.cancel, undefined)
    assert.equal(out.answer?.[0]?.hidden, 'allow_once')
  })
}

for (const value of ['allow_this_once', 'just_once', 'only_once', 'allow_once_for_this_app', 'ALLOWOnce', 'allowOnce']) {
  test(`FIX-1-REV2 (D1-3): positive value variant accepted (${value})`, () => {
    const out = persistField({ type: 'string', enum: [value, 'allow_always'] })
    assert.equal(out.cancel, undefined)
    assert.equal(out.answer?.[0]?.hidden, value)
  })
}

for (const value of [
  'not_allow', 'do_not_allow', 'never_ever_allow', 'refuse_to_allow_once',
  'dis_allow', 'revoke_allow', 'noAllow', 'allow_once\0', 'allow_once_never',
  'anti_allow', 'without_allowing', 'stop_allowing', 'cancel_once',
]) {
  test(`FIX-1-REV2 (D1-4): adversarial value blocked (${JSON.stringify(value)})`, () => {
    const out = persistField({ type: 'string', enum: [value, 'allow_always'] })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

for (const title of [
  'Never allow', 'Decline once', '거절', 'Allow always', 'Allow for session', 'Not once', 'Disallow',
  'Allow once (do not allow)', 'Do not remember, deny',
]) {
  test(`FIX-1-REV2 (D1-4): adversarial label blocked (${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

test('FIX-2-REV2 (D2-1): interrupt finishes run when browserRunHolds transitions to waiting during interruptTurn', async () => {
  let resolveInterrupt
  const events = []
  const chat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-hold-tr' } }
      if (method === 'turn/start') return { turn: { id: 'tu-hold-tr', status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt') return new Promise(resolve => { resolveInterrupt = resolve })
      return {}
    },
    respond: () => true,
    emit: event => events.push({ event: event.event, status: event.details?.status }),
  })
  chat.setConnection(true)
  const sent = await chat.send({ message: 'hi', clientThreadId: 'ct-hold-tr' })
  const run = chat.runs.get(`${sent.conversationId}/${sent.runId}`)
  const hold = { phase: 'turn', turnId: sent.runId, cancelled: false }
  chat.browserRunHolds.set(run, hold)

  const pending = chat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  hold.phase = 'waiting'
  resolveInterrupt({})
  const res = await pending

  assert.equal(res.accepted, true)
  assert.equal(run.status, 'interrupted')
  assert.equal(hold.cancelled, true)
  assert.equal(chat.browserRunHolds.has(run), false)
  assert.equal(events.filter(e => e.event === 'run.stop_requested').length, 1)
  assert.deepEqual(events.filter(e => e.event === 'run.completed').map(e => e.status), ['interrupted'])
})

test('FIX-2-REV2 (D2-2): holdRunForBrowserReply refuses to park a run after stopRequested', () => {
  const chat = new CodexChatRuntime({
    request: async () => ({}),
    respond: () => true,
    store: { getConversation: () => null },
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      conversationFlow: () => true,
      draftCheck: { mode: () => 'on' },
      browserEntry: { mode: () => 'on' },
    },
  })
  chat.heartbeatMode = () => 'on'
  chat.browserTaskHoldEligible = () => true
  chat.setReplyOpen = () => {}
  let marked = false
  chat.browserTaskStore = {
    paused: () => ({ id: 'task-1' }),
    markAsked: () => { marked = true },
  }
  const run = {
    conversationId: 't-sr',
    runId: 'r-sr',
    status: 'inProgress',
    stopRequested: true,
    messages: [{ id: 'm-1', role: 'assistant', status: 'complete', text: 'Continue?' }],
  }
  const hold = { phase: 'turn', turnId: 'r-sr', key: 'ct-sr', handedOff: true, cancelled: false, questionId: null }
  chat.browserRunHolds.set(run, hold)
  chat.flowRuns.set(run, { sent: [], closed: true, question: null, heartbeat: { resume: () => {} } })
  assert.equal(chat.holdRunForBrowserReply(run, { id: 'r-sr' }), false)
  assert.equal(hold.phase, 'turn')
  assert.equal(marked, false)
})

test('FIX-2-REV2 (D2-5): replyApproval and replyUserInput check segment engineId for left Claude threads', async () => {
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => true })
  codex.ensureReady = async () => {}
  engines.register(codex)
  engines.register(makeClaudeAdapter())
  const chat = new CodexChatRuntime({
    engines,
    store: { segmentOf: cid => cid === 'cl-left' ? { engineId: 'claude', engineProfileId: 'claude-default' } : null },
  })
  chat.setConnection('codex', true)
  chat.setConnection('claude', true)
  await assert.rejects(
    chat.replyApproval({ approvalId: 'x', conversationId: 'cl-left', runId: 'r1', decision: 'decline' }),
    error => error.code === 'STALE_APPROVAL' && error.httpStatus === 409,
  )
  await assert.rejects(
    chat.replyUserInput({ userInputId: 'x', conversationId: 'cl-left', runId: 'r1', action: 'skip' }),
    error => error.code === 'STALE_USER_INPUT' && error.httpStatus === 409,
  )
})

test('FIX-3-REV2 (D3-1): carriedInRun is delivered on next successful turn, cleared, and not duplicated', async () => {
  const inputs = []
  let attempt = 0
  const chat = new CodexChatRuntime({
    request: async (method, params) => {
      if (method === 'thread/start') return { thread: { id: 'th-car-2' } }
      if (method === 'turn/start') {
        attempt++
        if (attempt === 1) throw Object.assign(new Error('nope'), { code: -32000 })
        inputs.push(params.input.map(part => part.text))
        return { turn: { id: `tu-car-${attempt}`, status: 'completed', items: [] } }
      }
      return {}
    },
    respond: () => true,
  })
  chat.setConnection(true)
  chat.carriedInRun.set('ct-car-2', ['queued-1', 'queued-2'])

  await assert.rejects(chat.send({ message: 'try 1', clientThreadId: 'ct-car-2' }))
  assert.deepEqual(chat.carriedInRun.get('ct-car-2'), ['queued-1', 'queued-2'])

  const second = await chat.send({ message: 'try 2', clientThreadId: 'ct-car-2', conversationId: 'th-car-2' })
  assert.equal(chat.carriedInRun.has('ct-car-2'), false)
  assert.deepEqual(inputs[0], ['queued-1', 'queued-2', 'try 2'])

  await chat.send({ message: 'try 3', clientThreadId: 'ct-car-2', conversationId: second.conversationId })
  assert.deepEqual(inputs[1], ['try 3'])
})

// rev-hunt-chatrt-a-3 regression tests (fail-closed allowlist; no blacklist regression)
for (const [value, title] of [
  ['allow', '항상 허용'],
  ['allow', '항상 허락'],
  ['allow', '영구 허용'],
  ['allow', '세션 동안 허용'],
  ['allow', '계속 허용'],
  ['accept', 'Remember this choice'],
  ['approve', 'Every time'],
  ['allow', 'Save preference'],
  ['allow', 'Until quit'],
  ['allow_once', 'Grant indefinitely'],
]) {
  test(`FIX-1-REV3 (P1-1): persistence label blocked on persist and not preselected on enum (${value} | ${title})`, () => {
    const asPersist = persistField({
      type: 'string',
      oneOf: [{ const: value, title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(asPersist, { cancel: 'unsupportedField' })

    const asEnum = computerElicitationRequest({
      mode: 'form',
      serverName: 'cua_repl',
      message: 'Allow Codex to use Notes?',
      requestedSchema: {
        type: 'object',
        properties: { choice: { type: 'string', oneOf: [{ const: value, title }, { const: 'deny', title: 'Deny' }] } },
        required: ['choice'],
      },
    })
    assert.equal(asEnum.card?.fields?.[0]?.choice ?? null, null)
  })
}

for (const title of [
  '아니요', '허용하지 않음', '허락하지 않음', '승인 안 함', '차단',
  '불가', '무시', '건너뛰기', '비허용', '사용 안 함',
  'Don\u2019t allow', "Won't allow", 'Nope', 'Dismiss', 'Skip',
  'Prohibit', 'Refusal', 'Denial', 'not_allow', 'never_allow', 'noAllow', 'notAllowed',
]) {
  test(`FIX-1-REV3 (P1-2): refusal/negation label blocked (${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

for (const title of [
  'Never save or allow', 'Do not persist or allow', 'Do not remember or approve',
  'No store / skip', 'den\0y', 'Allow once\0',
]) {
  test(`FIX-1-REV3 (P1-3): disclaimer-abuse and NUL label blocked (${JSON.stringify(title)})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

for (const title of [
  'Allow once for AdBlock',
  'Allow once for uBlock Origin',
  'Allow once for BlockNote',
  'Allow once for Anti-Virus',
  'Allow once for Non-Stop Music',
  'Allow once (do not keep)',
  'Allow once for Notes (do not remember)',
]) {
  test(`FIX-1-REV3 (P1-4): legitimate app/qualifier label accepted (${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.equal(out.cancel, undefined)
    assert.equal(out.answer?.[0]?.hidden, 'allow_once')
  })
}

for (const title of [
  'Allow once for all apps',
  'Allow once for every app',
  'Allow once for Notes\nDeny always',
  'Allow once for 거절',
]) {
  test(`FIX-1-REV3 (P1-5): adversarial for-suffix blocked (${JSON.stringify(title)})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

test('FIX-2-REV3: assertThreadReady handles offline left Claude, segmentOf throw, and interrupt->finish E2E race', async () => {
  const engines = new EngineRegistry()
  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => true })
  codex.ensureReady = async () => {}
  engines.register(codex)
  engines.register(makeClaudeAdapter({ isReady: () => false }))
  const offlineChat = new CodexChatRuntime({
    engines,
    store: { segmentOf: cid => cid === 'cl-left' ? { engineId: 'claude', engineProfileId: 'claude-default' } : null },
  })
  offlineChat.setConnection('codex', true)
  offlineChat.setConnection('claude', false)
  await assert.rejects(
    offlineChat.replyApproval({ approvalId: 'x', conversationId: 'cl-left', runId: 'r1', decision: 'decline' }),
    error => error.code === 'ENGINE_UNAVAILABLE' && error.httpStatus === 503,
  )
  await assert.rejects(
    offlineChat.replyUserInput({ userInputId: 'x', conversationId: 'cl-left', runId: 'r1', action: 'skip' }),
    error => error.code === 'ENGINE_UNAVAILABLE' && error.httpStatus === 503,
  )

  const throwChat = new CodexChatRuntime({
    engines,
    store: { segmentOf: () => { throw new Error('db locked') } },
  })
  throwChat.setConnection('codex', true)
  await assert.rejects(
    throwChat.replyApproval({ approvalId: 'x', conversationId: 'cl-err', runId: 'r1', decision: 'decline' }),
    error => error.code === 'STALE_APPROVAL' && error.httpStatus === 409,
  )

  // interrupt() returns while turn is still inProgress, then finish(completed) arrives: must NOT park in waiting
  let markedAsked = false
  let replyOpenSet = null
  const events = []
  const raceChat = new CodexChatRuntime({
    request: async method => {
      if (method === 'thread/start') return { thread: { id: 'th-race' } }
      if (method === 'turn/start') return { turn: { id: 'tu-race', status: 'inProgress', items: [] } }
      if (method === 'turn/interrupt') return {}
      return {}
    },
    respond: () => true,
    emit: event => events.push({ event: event.event, status: event.details?.status }),
  })
  raceChat.heartbeatMode = () => 'on'
  raceChat.browserTaskHoldEligible = () => true
  raceChat.setReplyOpen = (_run, value) => { replyOpenSet = value }
  raceChat.browserTaskStore = {
    paused: () => ({ id: 'task-race' }),
    markAsked: (_task, value) => { markedAsked = value },
  }
  raceChat.setConnection(true)
  const sent = await raceChat.send({ message: 'hi', clientThreadId: 'ct-race' })
  raceChat.store = { getConversation: () => null }
  const run = raceChat.runs.get(`${sent.conversationId}/${sent.runId}`)
  run.messages.push({ id: 'm-q', role: 'assistant', status: 'complete', text: 'Continue?' })
  raceChat.flowRuns.set(run, { sent: [], closed: true, question: null, heartbeat: { resume: () => {} } })
  raceChat.browserRunHolds.set(run, { phase: 'turn', turnId: sent.runId, key: 'ct-race', handedOff: true, cancelled: false, questionId: null })

  await raceChat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  await raceChat.finish(run, { id: sent.runId, status: 'completed', items: [], error: null, itemsView: 'full' })
  assert.equal(run.status, 'completed')
  assert.equal(raceChat.browserRunHolds.has(run), false)
  assert.equal(markedAsked, false)
  assert.equal(replyOpenSet, null)
  assert.deepEqual(events.filter(e => e.event === 'run.completed').map(e => e.status), ['completed'])
  const second = await raceChat.interrupt({ conversationId: sent.conversationId, runId: sent.runId })
  assert.equal(second.accepted, false)
  assert.equal(second.alreadyTerminal, true)
})

// rev-hunt-chatrt-a-4 regression tests (F1-1 punctuation-only, F1-2/F1-3 for-app bypasses, F1-4 curly apostrophe)
for (const title of ['?', '???', '!', '...']) {
  test(`FIX-1-REV4 (F1-1): punctuation-only label blocked (${JSON.stringify(title)})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })

    const asEnum = computerElicitationRequest({
      mode: 'form',
      serverName: 'cua_repl',
      message: 'Allow Codex to use Notes?',
      requestedSchema: {
        type: 'object',
        properties: { choice: { type: 'string', oneOf: [{ const: 'allow_once', title }, { const: 'deny', title: 'Deny' }] } },
        required: ['choice'],
      },
    })
    assert.equal(asEnum.card?.fields?.[0]?.choice ?? null, null)
  })
}

for (const [value, title] of [
  ['allow', 'Allow once for ever'],
  ['allow_once', 'Allow once for ever'],
  ['allow_once', 'Allow once for 24 hours'],
  ['allow_once', 'Allow once for 1 hour'],
  ['allow_once', 'Allow once for 30 days'],
  ['allow_once', 'Allow once for today'],
  ['allow_once', 'Allow once for lifetime'],
  ['allow_once', 'Allow once for good'],
  ['allow_once', 'Allow once for unlimited time'],
  ['allow_once', 'Allow once for everything'],
  ['allow_once', 'Allow once for anything'],
  ['allow_once', 'Allow once for any app'],
  ['allow_once', 'Allow once for Notes and Safari'],
  ['allow_once', 'Allow once for Notes for 24 hours'],
  ['allow_once', 'Allow once for 평생'],
  ['allow_once', 'Allow once for 매일'],
  ['allow_once', 'Allow once for 하루 종일'],
  ['allow_once', 'Allow once for 모든 앱'],
  ['allow_once', 'Allow once for 전체 앱'],
]) {
  test(`FIX-1-REV4 (F1-2): duration/persistence/broad-scope for-suffix blocked (${value} | ${title})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: value, title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

for (const title of [
  'Allow once for nothing',
  'Allow once for skip',
  'Allow once for dismiss',
  'Allow once for block',
  'Allow once for prohibit',
  "Allow once for don't allow",
  "Allow once for won't allow",
  'Allow once for 허락하지 않음',
  'Allow once for 허용 안 함',
  'Allow once for 무시',
  'Allow once for 건너뛰기',
  'Allow once for Notes\u2028Skip',
  'Allow once for d\u200beny',
  'Allow once for a\u200blways',
  'Allow once for \u202eNotes',
]) {
  test(`FIX-1-REV4 (F1-3): refusal or invisible-Unicode for-suffix blocked (${JSON.stringify(title)})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.deepEqual(out, { cancel: 'unsupportedField' })
  })
}

for (const title of [
  'Allow once (don\u2019t remember)',
  'Allow once (don\u2019t save)',
]) {
  test(`FIX-1-REV4 (F1-4): curly-apostrophe qualifier accepted (${JSON.stringify(title)})`, () => {
    const out = persistField({
      type: 'string',
      oneOf: [{ const: 'allow_once', title }, { const: 'allow_always', title: 'Always allow' }],
    })
    assert.equal(out.cancel, undefined)
    assert.equal(out.answer?.[0]?.hidden, 'allow_once')
  })
}
