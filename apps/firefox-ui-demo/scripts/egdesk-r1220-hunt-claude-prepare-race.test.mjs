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

test('prepareTurn does not report ready while the initial start is still pending', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => ({
      opts, start: async () => { await gate }, sendUserMessage: () => true,
      close: async () => { opts.onExit({ code: 0 }) }, interrupt: async () => {},
      info: () => ({ init: null }), state: () => 'starting',
    }),
  })
  const started = await adapter.startThread({ model: 'claude-orig' })
  const first = adapter.prepareTurn({ threadId: started.thread.id, model: 'claude-next' })
  await tick()
  const second = await adapter.prepareTurn({ threadId: started.thread.id, model: 'claude-other' })
  release()
  assert.deepEqual(await first, { status: 'started' })
  assert.deepEqual(second, { status: 'skipped' })
  await adapter.dispose()
})

test('failed prepareTurn restores the previous session spec', async () => {
  let failStart = true
  const seenModels = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => {
      seenModels.push(opts.model)
      return {
        opts,
        start: async () => { if (failStart) throw Object.assign(new Error('spawn fail'), { code: 'CLAUDE_SPAWN_FAILED' }) },
        sendUserMessage: () => true, close: async () => { opts.onExit({ code: 0 }) },
        interrupt: async () => {}, info: () => ({ init: null }), state: () => 'running',
      }
    },
  })
  const started = await adapter.startThread({ model: 'claude-orig' })
  assert.deepEqual(await adapter.prepareTurn({ threadId: started.thread.id, model: 'claude-bad' }), { status: 'skipped' })
  failStart = false
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  assert.deepEqual(seenModels, ['claude-bad', 'claude-orig'])
  await adapter.dispose()
})
