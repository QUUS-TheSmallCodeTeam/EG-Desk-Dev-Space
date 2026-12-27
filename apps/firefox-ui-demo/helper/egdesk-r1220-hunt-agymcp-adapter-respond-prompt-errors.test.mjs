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

test('ADAPTER-4a: respond() still delivers serverRequest/resolved and schedules idle when proc.client.respond throws', async t => {
  let scheduledIdle = 0
  let onRequestRef = null
  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    setTimer(fn, ms) {
      scheduledIdle++
      return { fn, ms }
    },
    clearTimer() {},
    createClient({ onRequest, onExit }) {
      onRequestRef = onRequest
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-resp-throw', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        prompt() { return Promise.resolve({ stopReason: 'end_turn' }) },
        cancel() {},
        respond() {
          throw Object.assign(new Error('ACP process is not running'), { code: 'ACP_NOT_RUNNING' })
        },
        async close() {
          state = 'exited'
          onExit?.({ code: 0, signal: null })
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const notifications = []
  const serverRequests = []
  adapter.subscribe({
    notification: (_engineId, n) => notifications.push(n),
    serverRequest: (_engineId, req) => serverRequests.push(req),
  })

  await adapter.startThread({ cwd: os.tmpdir() })
  onRequestRef({
    id: 77,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-resp-throw',
      toolCall: { toolCallId: 'tc-1', kind: 'execute', title: 'echo hi', rawInput: { command: 'echo hi' } },
      options: [{ kind: 'allow_once', optionId: 'allow-1' }, { kind: 'reject_once', optionId: 'reject-1' }],
    },
  })
  assert.equal(serverRequests.length, 1)
  const rpcId = serverRequests[0].id
  assert.equal(adapter.owns(rpcId), true)

  const idleBefore = scheduledIdle
  const ok = adapter.respond(rpcId, { decision: 'accept' })
  assert.equal(ok, false)
  assert.equal(adapter.owns(rpcId), false)
  assert.equal(
    notifications.some(n => n.method === 'serverRequest/resolved' && n.params?.requestId === rpcId),
    true,
    'serverRequest/resolved must be emitted even when proc.client.respond throws',
  )
  assert.ok(scheduledIdle > idleBefore, 'idle timer must be rescheduled when respond fails outside an active turn')
})

test('ADAPTER-4b: synchronous throw from proc.client.prompt cleans up activeTurn instead of wedging session in RUN_IN_PROGRESS', async t => {
  let promptAttempt = 0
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
          return { sessionId: 'sess-sync-throw', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        prompt() {
          promptAttempt++
          if (promptAttempt === 1) {
            throw Object.assign(new Error('stdin write failure'), { code: 'ACP_NOT_RUNNING' })
          }
          return Promise.resolve({ stopReason: 'end_turn' })
        },
        cancel() {},
        respond() {},
        async close() {
          state = 'exited'
          onExit?.({ code: 0, signal: null })
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const notifications = []
  adapter.subscribe({ notification: (_engineId, n) => notifications.push(n) })

  await adapter.startThread({ cwd: os.tmpdir() })
  await adapter.startTurn({
    threadId: 'sess-sync-throw',
    input: [{ type: 'text', text: 'first prompt' }],
  })
  await new Promise(r => setImmediate(r))

  assert.equal(adapter.stats().activeTurns, 0, 'activeTurn must be cleared after synchronous prompt throw')
  const completed = notifications.filter(n => n.method === 'turn/completed')
  assert.equal(completed.length, 1)
  assert.equal(completed[0].params.turn.status, 'failed')

  // Next turn must NOT fail with 409 RUN_IN_PROGRESS
  await adapter.startTurn({
    threadId: 'sess-sync-throw',
    input: [{ type: 'text', text: 'second prompt' }],
  })
  await new Promise(r => setImmediate(r))
  assert.equal(adapter.stats().activeTurns, 0)
  assert.equal(notifications.filter(n => n.method === 'turn/completed').length, 2)
})
