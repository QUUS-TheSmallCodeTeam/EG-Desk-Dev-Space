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
    models: [
      { id: 'model-base', displayName: 'Base', isDefault: true, supportedEfforts: [], defaultEffort: null },
      { id: 'model-custom', displayName: 'Custom', isDefault: false, supportedEfforts: [], defaultEffort: null },
    ],
    checkedAt: Date.now(),
  }
}

test('ADAPTER-2a: startThread does not swallow ACP process crash during defaultModel setModel or leak resident/MCP slot', async t => {
  const mcpServer = createAntigravityCardMcpServer()
  t.after(() => mcpServer.close())

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    defaultModel: 'model-custom',
    resolveExecutable: () => '/usr/bin/agy-fake',
    mcpServer,
    createClient({ onExit }) {
      let state = 'idle'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: false, mcpCapabilities: { http: true } }),
        async start() {
          state = 'ready'
          return this.info()
        },
        async newSession() {
          return {
            sessionId: 'sess-crash-default-model',
            models: {
              currentModelId: 'model-base',
              availableModels: [{ id: 'model-base' }, { id: 'model-custom' }],
            },
          }
        },
        async setModel() {
          state = 'exited'
          onExit?.({ code: 1, signal: null })
          throw Object.assign(new Error('Antigravity ACP process exited (code 1)'), { code: 'ACP_PROCESS_EXITED' })
        },
        async close() {
          state = 'exited'
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await assert.rejects(
    () => adapter.startThread({ cwd: os.tmpdir() }),
    err => err?.code === 'ENGINE_UNAVAILABLE',
    'process crash during defaultModel setModel must reject startThread instead of falling back',
  )
  assert.equal(adapter.stats().sessions, 0, 'failed startThread must not commit dead session')
  assert.equal(adapter.stats().residentProcesses, 0, 'failed startThread must not leak resident slot')
  assert.equal(mcpServer.activeSessions(), 0, 'failed startThread must unregister MCP nonce')
})

test('ADAPTER-2b: resumeThread summary_fallback rejects if ACP process exits while resolving priorMessages', async t => {
  const mcpServer = createAntigravityCardMcpServer()
  t.after(() => mcpServer.close())

  let triggerExit = null
  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resumeFallbackEnabled: true,
    resolveExecutable: () => '/usr/bin/agy-fake',
    mcpServer,
    createClient({ onExit }) {
      let state = 'idle'
      triggerExit = () => {
        if (state === 'exited') return
        state = 'exited'
        onExit?.({ code: 1, signal: null })
      }
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: false, mcpCapabilities: { http: true } }),
        async start() {
          state = 'ready'
          return this.info()
        },
        async newSession() {
          return {
            sessionId: 'sess-fallback-new',
            models: { currentModelId: 'model-base', availableModels: [{ id: 'model-base' }] },
          }
        },
        async setModel() { return {} },
        async close() {
          state = 'exited'
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await assert.rejects(
    () => adapter.resumeThread({
      threadId: 'sess-orig-1',
      cwd: os.tmpdir(),
      priorMessages: async () => {
        triggerExit()
        return [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'hi' }]
      },
    }),
    err => err?.code === 'ENGINE_UNAVAILABLE',
    'resumeThread must reject when ACP process exits during priorMessages resolution',
  )
  assert.equal(adapter.stats().sessions, 0, 'failed resumeThread must not commit dead session')
  assert.equal(adapter.stats().residentProcesses, 0)
  assert.equal(adapter.stats().resume.counts.summary_fallback, 0)
  assert.equal(mcpServer.activeSessions(), 0)
})
