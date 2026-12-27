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

function makeHarness() {
  const transports = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    forkEphemeral: () => true,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => {
      const t = {
        opts,
        start: async () => {
          // Simulate CLI sending system/init once at startup, before any turn is sent.
          opts.onMessage({ type: 'system', subtype: 'init', session_id: opts.sessionId, claude_code_version: '2.1.300', capabilities: [] })
        },
        sendUserMessage: () => true,
        close: async () => { opts.onExit({ code: 0 }) },
        interrupt: async () => {},
        info: () => ({ init: null }),
        state: () => 'running',
      }
      transports.push(t)
      return t
    },
  })
  return { adapter, transports }
}

test('F8-1: ephemeral conversation keeps hasHistory when init arrived during prepareTurn and first turn crashes', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread({ ephemeral: true })
  assert.deepEqual(await h.adapter.prepareTurn({ threadId: started.thread.id }), { status: 'started' })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first message' }] })
  // Process crashes before any assistant/result arrives (no second system/init either).
  h.transports[0].opts.onExit({ code: 1 })
  await assert.rejects(
    h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'second message' }] }),
    err => err.code === 'THREAD_NOT_FOUND',
  )
  assert.equal(h.transports.length, 1)
  await h.adapter.dispose()
})

test('F8-1: ordinary conversation uses --resume after crash following prepareTurn init and first turn send', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread()
  assert.deepEqual(await h.adapter.prepareTurn({ threadId: started.thread.id }), { status: 'started' })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first message' }] })
  h.transports[0].opts.onExit({ code: 1 })
  await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'second message' }] })
  assert.equal(h.transports.length, 2)
  assert.equal(h.transports[1].opts.resume, started.thread.id)
  assert.equal(h.transports[1].opts.sessionId, undefined)
  await h.adapter.dispose()
})
