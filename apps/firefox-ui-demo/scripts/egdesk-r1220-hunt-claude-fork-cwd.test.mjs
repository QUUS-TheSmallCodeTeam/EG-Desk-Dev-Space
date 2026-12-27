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

test('resumeThread rejects cwd change on an unstarted fork, matching startTurn', async () => {
  const transports = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    forkEphemeral: () => true,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    createTransport: opts => {
      const t = {
        opts, start: async () => {}, sendUserMessage: () => true,
        close: async () => { opts.onExit({ code: 0 }) }, interrupt: async () => {},
        info: () => ({ init: null }), state: () => 'running',
      }
      transports.push(t)
      return t
    },
  })
  const source = await adapter.startThread()
  await adapter.startTurn({ threadId: source.thread.id, input: [{ type: 'text', text: 'hi' }] })
  transports[0].opts.onMessage({ type: 'result', subtype: 'success', is_error: false, session_id: source.thread.id })
  const forked = await adapter.forkThread({ threadId: source.thread.id })
  await assert.rejects(
    adapter.resumeThread({ threadId: forked.thread.id, cwd: '/fixture/other-folder' }),
    err => err.code === 'CWD_CHANGE_UNSUPPORTED' && err.definite === true,
  )
  await adapter.dispose()
})
