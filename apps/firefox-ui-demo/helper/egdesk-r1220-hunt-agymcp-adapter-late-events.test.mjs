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

test('ADAPTER-3: late notification, permission request, and exit from replaced process do not corrupt new process turn', async t => {
  const procs = []
  let resolveTurn2 = null

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onNotification, onRequest, onExit }) {
      const idx = procs.length
      let state = 'idle'
      const responses = []
      const client = {
        idx,
        responses,
        _onNotification: onNotification,
        _onRequest: onRequest,
        _onExit: onExit,
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() {
          state = 'ready'
          return this.info()
        },
        async newSession() {
          return { sessionId: 'sess-late', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async loadSession() {
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        prompt() {
          if (idx === 1) {
            return new Promise(resolve => { resolveTurn2 = resolve })
          }
          return Promise.resolve({ stopReason: 'end_turn' })
        },
        cancel() {},
        respond(id, result, error) {
          responses.push({ id, result, error })
        },
        async close() {
          // Simulate a close that resolves before a delayed child onExit fires
          if (idx === 0) {
            state = 'closing'
            return
          }
          state = 'exited'
          onExit?.({ code: 0, signal: null })
        },
      }
      procs.push(client)
      return client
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
  await adapter.releaseThread('sess-late')
  await adapter.resumeThread({ threadId: 'sess-late', cwd: os.tmpdir() })
  assert.equal(procs.length, 2)

  await adapter.startTurn({
    threadId: 'sess-late',
    input: [{ type: 'text', text: 'live turn on proc2' }],
  })
  assert.equal(adapter.stats().activeTurns, 1)

  const proc1 = procs[0]
  const proc2 = procs[1]

  // 1. Late session/update from replaced proc1 must be ignored
  proc1._onNotification({
    method: 'session/update',
    params: {
      sessionId: 'sess-late',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'STALE_PROC1_CHUNK' } },
    },
  })
  assert.equal(
    notifications.some(n => n.method === 'item/agentMessage/delta' && n.params?.delta?.includes('STALE_PROC1_CHUNK')),
    false,
    'late session/update from replaced proc1 must not leak into active turn on proc2',
  )

  // 2. Late permission request from replaced proc1 must NOT emit an unanswerable serverRequest
  proc1._onRequest({
    id: 99,
    method: 'session/request_permission',
    params: {
      sessionId: 'sess-late',
      toolCall: { toolCallId: 'tc-stale', kind: 'execute', title: 'echo stale', rawInput: { command: 'echo stale' } },
      options: [{ kind: 'allow_once', optionId: 'allow-1' }, { kind: 'reject_once', optionId: 'reject-1' }],
    },
  })
  assert.equal(serverRequests.length, 0, 'late permission request from replaced proc1 must not emit serverRequest')
  assert.equal(proc1.responses.length, 1, 'late permission request from replaced proc1 should receive cancelled response')
  assert.deepEqual(proc1.responses[0].result, { outcome: { outcome: 'cancelled' } })

  // 3. Late onExit from replaced proc1 must NOT terminate proc2 active turn
  proc1._onExit({ code: 1, signal: null })
  assert.equal(adapter.stats().activeTurns, 1, 'late onExit from proc1 must not kill proc2 active turn')
  assert.equal(
    notifications.some(n => n.method === 'turn/completed'),
    false,
    'late onExit from proc1 must not emit turn/completed for proc2 turn',
  )

  // 4. Live proc2 finishes its own turn cleanly
  proc2._onNotification({
    method: 'session/update',
    params: {
      sessionId: 'sess-late',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FRESH_PROC2_REPLY' } },
    },
  })
  resolveTurn2({ stopReason: 'end_turn' })
  await new Promise(r => setImmediate(r))

  const completed = notifications.filter(n => n.method === 'turn/completed')
  assert.equal(completed.length, 1)
  assert.equal(completed[0].params.turn.status, 'completed')
  assert.equal(
    notifications.some(n => n.method === 'item/agentMessage/delta' && n.params?.delta === 'FRESH_PROC2_REPLY'),
    true,
  )
})
