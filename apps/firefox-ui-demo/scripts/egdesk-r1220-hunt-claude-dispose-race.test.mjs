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

const tick = () => new Promise(resolve => setImmediate(resolve))

test('concurrent dispose() calls wait until in-flight process close finishes', async () => {
  let closeDone = false
  let releaseClose
  const closeGate = new Promise(resolve => { releaseClose = resolve })
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => ({
      opts, start: async () => {}, sendUserMessage: () => true,
      close: async () => { await closeGate; closeDone = true; opts.onExit({ code: 0 }) },
      interrupt: async () => {}, info: () => ({ init: null }), state: () => 'running',
    }),
  })
  const started = await adapter.startThread()
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  const firstDispose = adapter.dispose()
  await tick()
  let secondSettled = false
  const secondDispose = adapter.dispose().then(() => { secondSettled = true })
  await tick()
  assert.equal(secondSettled, false)
  assert.equal(closeDone, false)
  releaseClose()
  await Promise.all([firstDispose, secondDispose])
  assert.equal(closeDone, true)
  assert.equal(secondSettled, true)
})
