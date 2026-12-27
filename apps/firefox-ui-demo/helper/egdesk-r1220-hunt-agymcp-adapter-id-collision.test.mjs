import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { createAntigravityCardMcpServer } from './antigravity-card-mcp-server.mjs'

function readySnapshot() {
  return {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'model-a', displayName: 'Model A', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    checkedAt: Date.now(),
  }
}

function makeFakeClientFactory(sessionIds, { newSessionDelayMs = 0 } = {}) {
  const clients = []
  let idx = 0
  return {
    clients,
    createClient({ onNotification, onRequest, onExit }) {
      const myIdx = idx++
      const sid = typeof sessionIds === 'function' ? sessionIds(myIdx) : sessionIds[myIdx]
      let state = 'idle'
      const client = {
        idx: myIdx,
        closedCount: 0,
        _onNotification: onNotification,
        _onRequest: onRequest,
        _onExit: onExit,
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: true } }),
        async start() {
          state = 'ready'
          return this.info()
        },
        async newSession() {
          if (newSessionDelayMs > 0) await new Promise(r => setTimeout(r, newSessionDelayMs))
          return { sessionId: sid, models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async prompt() { return { stopReason: 'end_turn' } },
        cancel() {},
        respond() {},
        async close() {
          client.closedCount++
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
      clients.push(client)
      return client
    },
  }
}

test('ADAPTER-1: startThread rejects duplicate sessionId without overwriting or orphaning existing live session', async t => {
  const mcpServer = createAntigravityCardMcpServer()
  t.after(() => mcpServer.close())
  const factory = makeFakeClientFactory(['sess-dup', 'sess-dup'])
  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient: factory.createClient,
    mcpServer,
    residentLimit: 2,
  })
  t.after(() => adapter.dispose())

  const first = await adapter.startThread({ cwd: os.tmpdir() })
  assert.equal(first.thread.id, 'sess-dup')
  assert.equal(adapter.stats().residentProcesses, 1)
  assert.equal(mcpServer.activeSessions(), 1)

  await assert.rejects(
    () => adapter.startThread({ cwd: os.tmpdir() }),
    err => err?.code === 'ENGINE_UNAVAILABLE' && err?.engineCode === 'ACP_SESSION_ID_COLLISION',
  )

  assert.equal(factory.clients[0].closedCount, 0, 'original session process must stay alive')
  assert.equal(factory.clients[1].closedCount, 1, 'colliding duplicate process must be aborted and closed')
  assert.equal(adapter.stats().residentProcesses, 1)
  assert.equal(mcpServer.activeSessions(), 1, 'colliding MCP nonce must be unregistered while original stays active')

  await adapter.dispose()
  assert.equal(factory.clients[0].closedCount, 1, 'dispose must close original session cleanly (not orphaned)')
  assert.equal(mcpServer.activeSessions(), 0)
})

test('ADAPTER-1b: concurrent startThread returning identical sessionId commits once and rejects duplicate cleanly', async t => {
  const mcpServer = createAntigravityCardMcpServer()
  t.after(() => mcpServer.close())
  const factory = makeFakeClientFactory(['sess-race-dup', 'sess-race-dup'], { newSessionDelayMs: 20 })
  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient: factory.createClient,
    mcpServer,
    residentLimit: 2,
  })
  t.after(() => adapter.dispose())

  const results = await Promise.allSettled([
    adapter.startThread({ cwd: os.tmpdir() }),
    adapter.startThread({ cwd: os.tmpdir() }),
  ])
  const fulfilled = results.filter(r => r.status === 'fulfilled')
  const rejected = results.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 1, 'exactly one concurrent startThread may succeed on colliding sessionId')
  assert.equal(rejected.length, 1, 'duplicate concurrent startThread must reject')
  assert.equal(rejected[0].reason?.engineCode, 'ACP_SESSION_ID_COLLISION')
  assert.equal(adapter.stats().residentProcesses, 1)
  assert.equal(mcpServer.activeSessions(), 1)
  assert.equal(factory.clients.filter(c => c.closedCount > 0).length, 1)
})
