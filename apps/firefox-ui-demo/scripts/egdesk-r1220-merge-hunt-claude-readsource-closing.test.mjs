import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createClaudeTransport } from '../helper/claude-engine-transport.mjs'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'test-account', planType: 'max' },
})
const READ_SPEC = [{ type: 'function', name: 'egdesk_read_source', description: 'Read', inputSchema: { type: 'object', properties: {} } }]

function makeFakeChild({ delayExitOnEofMs = 120 } = {}) {
  const child = new EventEmitter()
  child.pid = 42424
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  const writes = []
  child.stdin.setEncoding('utf8')
  let buf = ''
  child.stdin.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      if (!line.trim()) continue
      const msg = JSON.parse(line)
      writes.push(msg)
      if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
        child.stdout.write(JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: msg.request_id, response: { ok: true } },
        }) + '\n')
      }
    }
  })
  let exited = false
  const finish = (code, signal) => {
    if (exited) return
    exited = true
    child.emit('exit', code, signal)
    child.emit('close', code, signal)
  }
  child.stdin.on('end', () => {
    if (delayExitOnEofMs >= 0) {
      const t = setTimeout(() => finish(0, null), delayExitOnEofMs)
      t.unref?.()
    }
  })
  child.kill = sig => {
    if (sig === 'SIGKILL' || sig === 'SIGTERM') {
      const t = setTimeout(() => finish(null, sig), 25)
      t.unref?.()
    }
    return true
  }
  child.writes = writes
  return child
}

function sendReadSource(child, requestId, rpcId) {
  child.stdout.write(JSON.stringify({
    type: 'control_request',
    request_id: requestId,
    request: {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: { jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name: 'egdesk_read_source', arguments: {} } },
    },
  }) + '\n')
}

test('F3-1: real transport releaseThread() during egdesk_read_source collectUsage leaks no serverRequest', async () => {
  const child = makeFakeChild()
  const serverRequests = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => createClaudeTransport({
      ...opts,
      managedMcpConfig: false,
      spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    }),
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: READ_SPEC })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'read it' }] })
  sendReadSource(child, 'mcp-real-1', 1)
  await new Promise(r => setTimeout(r, 20))
  assert.ok(child.writes.some(w => w.type === 'control_request' && w.request?.subtype === 'get_context_usage'))
  assert.equal(serverRequests.length, 0)
  await adapter.releaseThread(started.thread.id)
  assert.equal(serverRequests.length, 0)
  await adapter.dispose()
})

test('F3-2: real transport dispose() during egdesk_read_source collectUsage leaks no serverRequest', async () => {
  const child = makeFakeChild()
  const serverRequests = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => createClaudeTransport({
      ...opts,
      managedMcpConfig: false,
      spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    }),
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: READ_SPEC })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'read it' }] })
  sendReadSource(child, 'mcp-real-2', 2)
  await new Promise(r => setTimeout(r, 20))
  assert.equal(serverRequests.length, 0)
  await adapter.dispose()
  assert.equal(serverRequests.length, 0)
})

test('F3-3: real transport startTurn(new model) during egdesk_read_source collectUsage leaks no serverRequest', async () => {
  const children = []
  const serverRequests = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => createClaudeTransport({
      ...opts,
      managedMcpConfig: false,
      spawnImpl: () => {
        const c = makeFakeChild()
        children.push(c)
        process.nextTick(() => c.emit('spawn'))
        return c
      },
    }),
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: READ_SPEC })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't1' }] })
  sendReadSource(children[0], 'mcp-real-3', 3)
  await new Promise(r => setTimeout(r, 20))
  children[0].stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id }) + '\n')
  await new Promise(r => setTimeout(r, 20))
  assert.equal(serverRequests.length, 0)
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't2' }], model: 'claude-other' })
  assert.equal(serverRequests.length, 0)
  await adapter.dispose()
})

test('F3-4: bounded proc blocked by init violation during egdesk_read_source collectUsage leaks no serverRequest', async () => {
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
      const t = {
        opts,
        start: async () => {},
        sendUserMessage: () => true,
        close: async () => { releaseUsage() },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
        request: async subtype => {
          if (subtype === 'get_context_usage') {
            await usageGate
            throw Object.assign(new Error('closed'), { code: 'CLAUDE_TRANSPORT_CLOSED' })
          }
          return {}
        },
      }
      transports.push(t)
      return t
    },
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: READ_SPEC, egdeskBoundedPolicy: 'browserBounded' })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 't1' }] })
  await transports[0].opts.controlHandlers.mcp_message(
    { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'egdesk_read_source', arguments: {} } } },
    { requestId: 'mcp-bounded-4' },
  )
  transports[0].opts.onMessage({ type: 'system', subtype: 'init', tools: ['Bash'], permissionMode: 'dontAsk', mcp_servers: [{ name: 'egdesk', status: 'connected' }] })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(serverRequests.length, 0)
  await adapter.dispose()
})
