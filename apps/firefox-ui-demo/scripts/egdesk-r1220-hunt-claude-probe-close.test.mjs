import test from 'node:test'
import assert from 'node:assert/strict'
import { createClaudeTransport } from '../helper/claude-engine-transport.mjs'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: null, versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'owner\x40example.com', planType: 'max' },
})

test('A4A: close() during probeVersion before spawn never emits onExit after close resolves', async () => {
  let finishProbe
  let spawnCalls = 0
  const exits = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false,
    execFileImpl: (file, args, opts, cb) => { finishProbe = () => cb(null, '2.1.300 (Claude Code)\n', '') },
    spawnImpl: () => { spawnCalls++; throw new Error('must not spawn') },
    onExit: info => exits.push(info),
  })
  const startPromise = transport.start().catch(err => err.code)
  await new Promise(resolve => setImmediate(resolve))
  await transport.close({ graceMs: 0, termMs: 0, killMs: 0 })
  assert.equal(exits.length, 0)
  finishProbe()
  assert.equal(await startPromise, 'CLAUDE_TRANSPORT_CLOSED')
  assert.equal(spawnCalls, 0)
  assert.equal(exits.length, 0)
})

test('A4B: releaseThread() during probeVersion never emits onProcessEnd for an unspawned child', async () => {
  let finishProbe
  let spawnCalls = 0
  const endEvents = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => ({ ...SIGNED_IN, version: '2.1.300' }),
    refreshStatus: async () => ({ ...SIGNED_IN, version: '2.1.300' }),
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    onProcessEnd: ev => endEvents.push(ev),
    createTransport: opts => createClaudeTransport({
      ...opts,
      version: null,
      managedMcpConfig: false,
      execFileImpl: (file, args, execOpts, cb) => { finishProbe = () => cb(null, '2.1.300 (Claude Code)\n', '') },
      spawnImpl: () => { spawnCalls++; throw new Error('must not spawn') },
    }),
  })
  const started = await adapter.startThread()
  const turnPromise = adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] }).catch(err => err.code)
  await new Promise(resolve => setImmediate(resolve))
  await adapter.releaseThread(started.thread.id)
  assert.equal(endEvents.length, 0)
  finishProbe()
  await turnPromise
  assert.equal(spawnCalls, 0)
  assert.equal(endEvents.length, 0)
  await adapter.dispose()
})
