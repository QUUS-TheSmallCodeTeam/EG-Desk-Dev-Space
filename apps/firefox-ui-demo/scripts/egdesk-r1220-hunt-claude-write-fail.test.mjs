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

function makeHarness({ shouldFail }) {
  const transports = []
  const notifications = []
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
        opts,
        start: async () => {},
        sendUserMessage: () => {
          if (shouldFail()) throw Object.assign(new Error('too large'), { code: 'CLAUDE_WRITE_TOO_LARGE' })
          return true
        },
        close: async () => { opts.onExit({ code: 0 }) },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
      }
      transports.push(t)
      return t
    },
  })
  adapter.subscribe({ notification: (_, msg) => notifications.push(msg) })
  const liveIdleTimers = () => timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs).length
  return { adapter, transports, notifications, liveIdleTimers }
}

test('sendUserMessage failure re-arms the idle timer on the reused process', async () => {
  let fail = false
  const h = makeHarness({ shouldFail: () => fail })
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first' }] })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  assert.equal(h.liveIdleTimers(), 1)
  fail = true
  await assert.rejects(
    h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'oversized' }] }),
    err => err.engineCode === 'CLAUDE_WRITE_TOO_LARGE' && err.definite === true,
  )
  assert.equal(h.liveIdleTimers(), 1)
  await h.adapter.dispose()
})

test('failed sendUserMessage never arms translator currentTurn for an unstarted turn', async () => {
  const h = makeHarness({ shouldFail: () => true })
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await assert.rejects(
    h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'fail' }] }),
    err => err.engineCode === 'CLAUDE_WRITE_TOO_LARGE',
  )
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  assert.equal(h.notifications.filter(n => n.method === 'turn/started').length, 0)
  const completed = h.notifications.filter(n => n.method === 'turn/completed')
  // The unstarted turnId (00000000-0000-4000-8000-000000000002) must never appear in a stray turn/completed.
  assert.equal(completed.some(n => n.params?.turn?.id != null || n.params?.turnId != null), false)
  await h.adapter.dispose()
})
