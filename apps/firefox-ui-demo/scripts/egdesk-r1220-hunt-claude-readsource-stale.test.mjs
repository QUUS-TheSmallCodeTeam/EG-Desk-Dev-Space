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
const READ_SPEC = [{ type: 'function', name: 'egdesk_read_source', description: 'Read', inputSchema: { type: 'object', properties: {} } }]

test('A1C: pending egdesk_read_source does not deliver serverRequest after process is replaced with delayed onExit', async () => {
  let releaseUsage
  const usageGate = new Promise(resolve => { releaseUsage = resolve })
  const transports = []
  const serverRequests = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => {
      const idx = transports.length
      const t = {
        opts,
        start: async () => {},
        sendUserMessage: () => true,
        close: async () => {}, // intentionally delay onExit on proc0
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
        request: async subtype => {
          if (subtype === 'get_context_usage' && idx === 0) {
            await usageGate
            return { maxTokens: 100000, totalTokens: 10 }
          }
          return {}
        },
      }
      transports.push(t)
      return t
    },
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: READ_SPEC })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't1' }] })
  await transports[0].opts.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_read_source', arguments: {} } } },
    { requestId: 'mcp-rs-stale' },
  )
  transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id })
  // Replace proc0 with proc1 while proc0's onExit has not yet fired.
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't2' }], model: 'claude-other' })
  assert.equal(serverRequests.length, 0)
  releaseUsage()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(serverRequests.length, 0)
  await adapter.dispose()
})
