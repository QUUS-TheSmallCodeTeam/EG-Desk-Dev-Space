import test from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ADAPTER_DEFAULTS, createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'test-account', planType: 'max' },
})
const TOOL_SPECS = [{ type: 'function', name: 'egdesk_list_context', description: 'List', inputSchema: { type: 'object', properties: {} } }]
const tick = () => new Promise(resolve => setImmediate(resolve))

test('F2-1: onControlCancel during prepareTurn (session.starting) never arms idle timer or closes starting process', async () => {
  let releaseStart
  const startGate = new Promise(resolve => { releaseStart = resolve })
  const timers = []
  const transports = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    createTransport: opts => {
      let closed = false
      const t = {
        opts,
        isClosed: () => closed,
        start: async () => {
          await startGate
          if (closed) throw Object.assign(new Error('closed'), { code: 'CLAUDE_TRANSPORT_CLOSED' })
        },
        sendUserMessage: () => true,
        close: async () => { closed = true; opts.onExit({ code: 0, signal: null, reason: 'closed' }) },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => (closed ? 'exited' : 'running'),
      }
      transports.push(t)
      return t
    },
  })
  const liveIdleTimers = () => timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs)
  const started = await adapter.startThread({ dynamicTools: TOOL_SPECS })
  const prepPromise = adapter.prepareTurn({ threadId: started.thread.id })
  await tick()
  transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-p1', input: { command: 'ls' } },
    { requestId: 'perm-p1' },
  )
  transports[0].opts.onControlCancel('perm-p1', 'can_use_tool', 'cancelled')
  assert.equal(liveIdleTimers().length, 0, 'idle timer must not be armed during session.starting via onControlCancel')
  for (const timer of liveIdleTimers()) timer.fn()
  await tick()
  assert.equal(transports[0].isClosed(), false, 'starting process must not be closed by idle timer')
  releaseStart()
  const prepRes = await prepPromise
  assert.equal(prepRes.status, 'started')
  assert.equal(liveIdleTimers().length, 1, 'idle timer must be armed once prepareTurn completes')
  await adapter.dispose()
})

test('F2-2: adapter.respond() during prepareTurn (session.starting) never arms idle timer', async () => {
  let releaseStart
  const startGate = new Promise(resolve => { releaseStart = resolve })
  const timers = []
  const transports = []
  const reqs = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    createTransport: opts => {
      const t = {
        opts,
        start: async () => { await startGate },
        sendUserMessage: () => true,
        respondControl: () => true,
        close: async () => { opts.onExit({ code: 0, signal: null, reason: 'closed' }) },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
      }
      transports.push(t)
      return t
    },
  })
  adapter.subscribe({ serverRequest: (_, r) => reqs.push(r) })
  const liveIdleTimers = () => timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs)
  const started = await adapter.startThread({ dynamicTools: TOOL_SPECS })
  const prepPromise = adapter.prepareTurn({ threadId: started.thread.id })
  await tick()
  transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-p2', input: { command: 'ls' } },
    { requestId: 'perm-p2' },
  )
  assert.equal(reqs.length, 1)
  assert.equal(adapter.respond(reqs[0].id, { decision: 'accept' }), true)
  assert.equal(liveIdleTimers().length, 0, 'idle timer must not be armed during session.starting via respond()')
  releaseStart()
  const prepRes = await prepPromise
  assert.equal(prepRes.status, 'started')
  assert.equal(liveIdleTimers().length, 1, 'idle timer must be armed once prepareTurn completes')
  await adapter.dispose()
})

test('F2-3: idle timer callback captured after prepareTurn cannot close process during turnStarting or starting', async () => {
  let releaseClose
  const closeGate = new Promise(resolve => { releaseClose = resolve })
  const timers = []
  let closeCalls = 0
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    createTransport: opts => {
      const idx = closeCalls
      return {
        start: async () => {},
        sendUserMessage: () => true,
        close: async () => {
          closeCalls++
          if (idx === 0) await closeGate
          opts.onExit({ code: 0, signal: null, reason: 'closed' })
        },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
      }
    },
  })
  const started = await adapter.startThread()
  await adapter.prepareTurn({ threadId: started.thread.id })
  const capturedTimer = timers.find(t => t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs)
  assert.ok(capturedTimer, 'prepareTurn must have armed idle timer')
  const turnP = adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }], model: 'claude-other' })
  await tick()
  assert.equal(capturedTimer.cleared, true)
  const before = closeCalls
  capturedTimer.fn()
  await tick()
  assert.equal(closeCalls, before, 'stale idle timer callback must not trigger extra closeProcess during turnStarting')
  releaseClose()
  const turn = await turnP
  assert.equal(turn.turn.status, 'inProgress')
  await adapter.dispose()
})
