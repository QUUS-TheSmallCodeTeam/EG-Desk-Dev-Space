import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'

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

test('ADAPTER-6: concurrent dispose() callers await full shutdown instead of returning early while processes are closing', async () => {
  let closeFinished = false
  let releaseClose = null
  const closeGate = new Promise(resolve => { releaseClose = resolve })

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-dispose-race', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          await closeGate
          state = 'exited'
          closeFinished = true
          onExit?.({ code: 0, signal: null })
        },
      }
    },
  })

  await adapter.startThread({ cwd: os.tmpdir() })

  const d1 = adapter.dispose()
  let d2Resolved = false
  const d2 = adapter.dispose().then(() => { d2Resolved = true })

  await new Promise(r => setTimeout(r, 20))
  assert.equal(d2Resolved, false, 'second concurrent dispose() must not resolve before shutdown completes')
  assert.equal(closeFinished, false)

  releaseClose()
  await Promise.all([d1, d2])
  assert.equal(closeFinished, true)
  assert.equal(d2Resolved, true)
})
