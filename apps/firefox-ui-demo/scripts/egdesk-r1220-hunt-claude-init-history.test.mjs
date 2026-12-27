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
          // Simulate CLI sending system/init before any user message is sent.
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

test('ephemeral conversation survives system/init before first turn if the prepared process exits', async () => {
  const h = makeHarness()
  const started = await h.adapter.startThread({ ephemeral: true })
  assert.deepEqual(await h.adapter.prepareTurn({ threadId: started.thread.id }), { status: 'started' })
  // Process dies before any user turn was ever sent.
  h.transports[0].opts.onExit({ code: 1 })
  const turn = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'first message' }] })
  assert.equal(turn.turn.status, 'inProgress')
  assert.equal(h.transports[1].opts.noSessionPersistence, true)
  assert.equal(h.transports[1].opts.resume, undefined)
  await h.adapter.dispose()
})

test('unstarted fork keeps forkSession/resume source if system/init arrived during prepareTurn', async () => {
  const h = makeHarness()
  const source = await h.adapter.startThread()
  await h.adapter.startTurn({ threadId: source.thread.id, input: [{ type: 'text', text: 'src' }] })
  h.transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: source.thread.id })
  const forked = await h.adapter.forkThread({ threadId: source.thread.id })
  assert.deepEqual(await h.adapter.prepareTurn({ threadId: forked.thread.id }), { status: 'started' })
  h.transports[1].opts.onExit({ code: 1 })
  await h.adapter.startTurn({ threadId: forked.thread.id, input: [{ type: 'text', text: 'branch first' }] })
  assert.equal(h.transports[2].opts.forkSession, true)
  assert.equal(h.transports[2].opts.resume, source.thread.id)
  assert.equal(h.transports[2].opts.sessionId, forked.thread.id)
  await h.adapter.dispose()
})
