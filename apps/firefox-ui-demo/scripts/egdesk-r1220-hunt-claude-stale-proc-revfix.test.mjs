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

function makeHarness(extra = {}) {
  const transports = []
  const notifications = []
  const serverRequests = []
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
        interrupt: async () => { throw new Error('interrupt failed') },
        info: () => ({ init: null }),
        state: () => 'running',
      }
      transports.push(t)
      return t
    },
    ...extra,
  })
  adapter.subscribe({
    notification: (_, msg) => notifications.push(msg),
    serverRequest: (_, req) => serverRequests.push(req),
  })
  const liveIdleTimers = () => timers.filter(t => !t.cleared && t.ms === CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs).length
  return { adapter, transports, notifications, serverRequests, liveIdleTimers }
}

test('F6-1: delayed onExit after closeProcess still settles the turn owned by that process', async () => {
  const endEvents = []
  const h = makeHarness({ onProcessEnd: ev => endEvents.push(ev) })
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  const turn = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'run' }] })
  // interrupt() rejects -> closeProcess() clears session.proc before onExit fires.
  await h.adapter.interruptTurn(started.thread.id, turn.turn.id)
  assert.equal(h.adapter.stats().activeTurns, 1)
  h.transports[0].opts.onExit({ code: null, signal: 'SIGTERM', reason: 'closed' })
  assert.equal(h.adapter.stats().activeTurns, 0)
  const completed = h.notifications.filter(n => n.method === 'turn/completed' && n.params.turnId === turn.turn.id)
  assert.equal(completed.length, 1)
  assert.equal(completed[0].params.turn.status, 'interrupted')
  assert.equal(endEvents[0]?.turnActive, true)
  const next = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'again' }] })
  assert.equal(next.turn.status, 'inProgress')
  await h.adapter.dispose()
})

test('F6-2: late onExit from a superseded process does not emit false thread/processEnded', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await h.adapter.prepareTurn({ threadId: started.thread.id, model: 'claude-a' })
  // Replace proc1 (which had no history) with proc2 on model change.
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first' }], model: 'claude-b' })
  h.transports[1].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  const before = h.notifications.filter(n => n.method === 'thread/processEnded').length
  h.transports[0].opts.onExit({ code: 0, signal: null, reason: 'closed' })
  const after = h.notifications.filter(n => n.method === 'thread/processEnded').length
  assert.equal(after, before)
  await h.adapter.dispose()
})

test('F6-3: late can_use_tool and mcp_message from a superseded process are ignored', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't1' }] })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't2' }], model: 'claude-other' })
  h.transports[1].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  assert.equal(h.liveIdleTimers(), 1)
  const permOut = h.transports[0].opts.controlHandlers.can_use_tool(
    { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-old', input: { command: 'ls' } },
    { requestId: 'stale-perm' },
  )
  const mcpOut = h.transports[0].opts.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_context', arguments: {} } } },
    { requestId: 'stale-mcp' },
  )
  assert.equal(permOut, undefined)
  assert.equal(mcpOut, undefined)
  assert.equal(h.serverRequests.length, 0)
  assert.equal(h.liveIdleTimers(), 1)
  await h.adapter.dispose()
})
