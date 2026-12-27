import test from 'node:test'
import assert from 'node:assert/strict'
import { CLAUDE_ADAPTER_DEFAULTS, createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'owner\x40example.com', planType: 'max' },
})
const TOOL_SPECS = [{ type: 'function', name: 'egdesk_list_context', description: 'List', inputSchema: { type: 'object', properties: {} } }]

const tick = () => new Promise(resolve => setImmediate(resolve))

test('A5A/A5G: cancelling a pending control request while startTurn awaits ensureProcess never arms the idle timer', async () => {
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
        start: async () => { await startGate },
        sendUserMessage: () => { if (closed) throw Object.assign(new Error('closed'), { code: 'CLAUDE_TRANSPORT_STATE' }); return true },
        close: async () => { closed = true; opts.onExit({ code: 0 }) },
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
  // prepareTurn starts proc0 (session.proc is set while session.starting is still pending).
  const prepPromise = adapter.prepareTurn({ threadId: started.thread.id })
  await tick()
  // startTurn sets session.turnStarting = true and awaits session.starting.
  const turnPromise = adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  await tick()
  // Cancel arrives while session.turnStarting === true and session.activeTurn === null.
  transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-1', input: { command: 'ls' } },
    { requestId: 'perm-1' },
  )
  transports[0].opts.onControlCancel('perm-1', 'can_use_tool', 'cancelled')
  assert.equal(liveIdleTimers().length, 0, 'idle timer must not be armed during turnStarting')
  releaseStart()
  await Promise.all([prepPromise, turnPromise])
  assert.equal(adapter.stats().activeTurns, 1)
  assert.equal(liveIdleTimers().length, 0, 'idle timer must not stay live during activeTurn')
  await adapter.dispose()
})

test('A5G: idle timer armed earlier cannot close the process while turnStarting is true', async () => {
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
        start: async () => { await startGate },
        sendUserMessage: () => { if (closed) throw Object.assign(new Error('closed'), { code: 'CLAUDE_TRANSPORT_STATE' }); return true },
        close: async () => { closed = true; opts.onExit({ code: 0 }) },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => (closed ? 'exited' : 'running'),
      }
      transports.push(t)
      return t
    },
  })
  const started = await adapter.startThread({ dynamicTools: TOOL_SPECS })
  const prepPromise = adapter.prepareTurn({ threadId: started.thread.id })
  await tick()
  const turnPromise = adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  await tick()
  transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-2', input: { command: 'ls' } },
    { requestId: 'perm-2' },
  )
  transports[0].opts.onControlCancel('perm-2', 'can_use_tool', 'cancelled')
  for (const timer of timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs)) {
    timer.fn()
  }
  releaseStart()
  const [, turn] = await Promise.all([prepPromise, turnPromise])
  assert.equal(turn.turn.status, 'inProgress')
  assert.equal(adapter.stats().activeTurns, 1)
  await adapter.dispose()
})
