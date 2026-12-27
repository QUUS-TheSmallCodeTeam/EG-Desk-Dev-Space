import test from 'node:test'
import assert from 'node:assert/strict'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'owner\x40example.com', planType: 'max' },
})
const TOOL_SPECS = [{ type: 'function', name: 'egdesk_list_context', description: 'List', inputSchema: { type: 'object', properties: {} } }]

function makeHarness(extra = {}) {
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
        sendUserMessage: () => true,
        close: async () => {},
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
      }
      transports.push(t)
      return t
    },
    ...extra,
  })
  adapter.subscribe({ notification: (_, msg) => notifications.push(msg) })
  return { adapter, transports, notifications, timers }
}

test('late onExit from a superseded process does not fail the replacement turn or report turnActive', async () => {
  const endEvents = []
  const h = makeHarness({ onProcessEnd: ev => endEvents.push(ev) })
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first' }] })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  const second = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'second' }], model: 'claude-other' })
  assert.equal(h.transports.length, 2)
  // Superseded process exits late while the replacement turn is active.
  h.transports[0].opts.onExit({ code: 0, signal: null, reason: 'closed' })
  assert.equal(h.adapter.stats().activeTurns, 1)
  assert.equal(h.notifications.some(n => n.method === 'turn/completed' && n.params.turnId === second.turn.id), false)
  assert.equal(endEvents[0]?.turnActive, false)
  await h.adapter.dispose()
})

test('late onMessage from a superseded process does not poison or complete the replacement turn', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first' }] })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  const second = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'second' }], model: 'claude-other' })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  assert.equal(h.adapter.stats().activeTurns, 1)
  assert.equal(h.notifications.some(n => n.method === 'turn/completed' && n.params.turnId === second.turn.id), false)
  await h.adapter.dispose()
})
