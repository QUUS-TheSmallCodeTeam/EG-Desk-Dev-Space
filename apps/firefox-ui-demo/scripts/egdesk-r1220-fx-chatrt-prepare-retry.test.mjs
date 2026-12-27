import test from 'node:test'
import assert from 'node:assert/strict'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

for (let waits = 0; waits <= 16; waits++) test(`S3: retry ${waits} microtasks after failed preparation`, async t => {
  const gate = Promise.withResolvers()
  const launches = [], writes = []
  const snapshot = () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
    auth: { status: 'signedIn', method: 'claudeai', account: 'test', planType: 'max' } })
  const adapter = createClaudeEngineAdapter({
    snapshot, refreshStatus: snapshot, platform: 'darwin', defaultCwd: '/fixture/project',
    env: { HOME: process.env.HOME, PATH: '/bin' }, resolveExecutable: () => '/fixture/claude',
    createTransport({ model, effort }) {
      const first = !launches.length
      launches.push([model, effort])
      return {
        start: async () => first ? gate.promise : null,
        close: async () => { await Promise.resolve() },
        sendUserMessage: () => writes.push([model, effort]),
        state: () => 'running', info: () => ({ init: null }),
      }
    },
  })
  t.after(() => adapter.dispose())
  const { thread: { id: threadId } } = await adapter.startThread({ model: 'claude-orig' })
  const send = () => adapter.startTurn({ threadId, input: [{ type: 'text', text: 'hi' }] })
  const preparation = adapter.prepareTurn({ threadId, model: 'claude-test', effort: 'high' })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(launches, [['claude-test', 'high']])
  gate.reject(new Error('prepare failed'))
  for (let i = 0; i < waits; i++) await Promise.resolve()
  const joined = await send().then(() => true, () => false)
  assert.equal((await preparation).status, 'skipped')
  if (!joined) await send()
  assert.deepEqual(writes, [['claude-orig', null]])
  assert.deepEqual(launches, [['claude-test', 'high'], ['claude-orig', null]])
})
