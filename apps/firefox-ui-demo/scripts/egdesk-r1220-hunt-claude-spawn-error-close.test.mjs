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
  child.pid = undefined
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = () => true
  return child
}

test('F5-1: close() called while awaiting spawn settles promptly when child emits ENOENT error', async () => {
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
  process.nextTick(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })))
  const [startCode] = await Promise.all([startPromise, closePromise])
  const elapsed = Date.now() - startedAt
  assert.equal(startCode, 'CLAUDE_NOT_FOUND')
  assert.equal(exits.length, 1)
  assert.equal(exits[0].reason, 'closed')
  assert.equal(transport.state(), 'exited')
  assert.ok(elapsed < 400, `expected prompt close on ENOENT without fallback wait, took ${elapsed}ms`)
})
