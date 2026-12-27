import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createClaudeTransport } from '../helper/claude-engine-transport.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })

const tick = () => new Promise(resolve => setImmediate(resolve))

function fakeChild() {
  const child = new EventEmitter()
  child.pid = 4242
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.signals = []
  child.kill = signal => { child.signals.push(signal); return true }
  return child
}

test('close() called while awaiting spawn settles promptly after start() kills the child', async () => {
  const child = fakeChild()
  const exits = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    timeouts: { exitCloseFallbackMs: 600, closeGraceMs: 50, closeTermMs: 50, closeKillMs: 50 },
    spawnImpl: () => child,
    onExit: info => exits.push(info),
  })
  const startPromise = transport.start().catch(err => err.code)
  await tick()
  const startedAt = Date.now()
  const closePromise = transport.close({ graceMs: 0, termMs: 0, killMs: 0 })
  process.nextTick(() => child.emit('spawn'))
  const [startCode] = await Promise.all([startPromise, closePromise])
  const elapsed = Date.now() - startedAt
  assert.equal(startCode, 'CLAUDE_TRANSPORT_CLOSED')
  assert.equal(exits.length, 1)
  assert.equal(exits[0].reason, 'closed')
  assert.equal(transport.state(), 'exited')
  assert.ok(elapsed < 400, `expected prompt close without fallback wait, took ${elapsed}ms`)
})
