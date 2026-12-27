import test from 'node:test'
import assert from 'node:assert/strict'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

async function fixture(t, start = async () => {}) {
  const transports = []
  const snapshot = () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
    auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'test-account', planType: 'max' } })
  const adapter = createClaudeEngineAdapter({
    snapshot, refreshStatus: snapshot, platform: 'darwin', defaultCwd: '/fixture/project',
    env: { HOME: '/fixture/home', PATH: '/bin' }, resolveExecutable: () => '/fixture/bin/claude',
    createTransport(opts) {
      const index = transports.length
      const proc = { opts, writes: 0, closes: 0, start: () => start(index),
        sendUserMessage() { proc.writes++ }, close: async () => { proc.closes++ },
        state: () => 'running', info: () => ({ init: null }) }
      transports.push(proc)
      return proc
    },
  })
  t.after(() => adapter.dispose())
  const { thread: { id: threadId } } = await adapter.startThread({ model: 'claude-orig' })
  const send = (params = {}) => adapter.startTurn({ threadId, input: [{ type: 'text', text: 'hi' }], ...params })
  return { adapter, transports, threadId, send }
}

for (const state of ['current', 'replaced', 'exited']) test(`S2: fatal notice from ${state} process`, async t => {
  const { adapter, transports, threadId, send } = await fixture(t)
  await adapter.prepareTurn({ threadId })
  await send(state === 'current' ? {} : { model: 'claude-next' })
  if (state === 'exited') transports[0].opts.onExit({ code: 0 })
  transports[0].opts.onNotice({ code: 'CLAUDE_CAPABILITIES_MISSING', fatal: true })
  assert.equal(adapter.isReady(), state !== 'current')
  assert.equal(transports.at(-1).closes, state === 'current' ? 1 : 0)
})

for (const outcome of ['fail', 'success', 'override']) for (const late of [true, false]) {
  test(`S3: prepare and start join ${outcome}, after spawn=${late}`, async t => {
    const gate = Promise.withResolvers()
    const { adapter, transports, threadId, send } = await fixture(t, async index => {
      if (index === 0) await gate.promise
    })
    const prep = adapter.prepareTurn({ threadId, model: 'claude-new', effort: 'high' })
    if (late) await new Promise(resolve => setImmediate(resolve))
    const joined = send(outcome === 'override' ? { model: 'claude-explicit', effort: 'medium' } : {})
    if (outcome === 'fail') {
      gate.reject(new Error('start failed'))
      await assert.rejects(joined)
      assert.equal((await prep).status, 'skipped')
      await send()
      assert.deepEqual(transports.map(p => [p.opts.model, p.opts.effort]), [['claude-new', 'high'], ['claude-orig', null]])
    } else {
      gate.resolve()
      assert.equal((await prep).status, 'started')
      assert.equal((await joined).turn.status, 'inProgress')
      const writer = transports.filter(p => p.writes)
      assert.deepEqual(writer.map(p => [p.opts.model, p.opts.effort]), outcome === 'override' ? [['claude-explicit', 'medium']] : [['claude-new', 'high']])
    }
  })
}
