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

test('F1-3: cancelling a pending control request while idle re-arms the idle timer', async () => {
  const transports = []
  const timers = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    createTransport: opts => {
      const t = {
        opts, start: async () => {}, sendUserMessage: () => true,
        close: async () => { opts.onExit({ code: 0 }) }, interrupt: async () => {},
        info: () => ({ init: null }), state: () => 'running',
      }
      transports.push(t)
      return t
    },
  })
  const liveIdleTimers = () => timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs).length
  const started = await adapter.startThread({ dynamicTools: TOOL_SPECS })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  assert.equal(liveIdleTimers(), 1)
  transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-1', input: { command: 'ls' } },
    { requestId: 'perm-idle' },
  )
  assert.equal(liveIdleTimers(), 0)
  transports[0].opts.onControlCancel('perm-idle', 'can_use_tool', 'cancelled')
  assert.equal(liveIdleTimers(), 1)
  await adapter.dispose()
})
