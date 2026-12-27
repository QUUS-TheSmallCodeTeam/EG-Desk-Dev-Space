import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createClaudeTransport } from '../helper/claude-engine-transport.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fakeChild() {
  const child = new EventEmitter()
  child.pid = 4242
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.exited = false
  let buffer = ''
  child.stdin.setEncoding('utf8')
  child.stdin.on('data', data => {
    buffer += data
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 1)
      if (msg.type === 'control_request' && msg.request.subtype === 'initialize') {
        child.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\n')
      }
    }
  })
  child.stdin.on('end', () => child.exit(0, null))
  child.kill = signal => { child.exit(null, signal); return true }
  child.exit = (code, signal) => {
    if (child.exited) return
    child.exited = true
    child.stdout.end()
    child.stderr.end()
    setImmediate(() => { child.emit('exit', code, signal); setImmediate(() => child.emit('close', code, signal)) })
  }
  return child
}

test('sub-millisecond timeoutMs falls back to controlMs instead of truncating to 0ms', async () => {
  const child = fakeChild()
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    timeouts: { controlMs: 5000 },
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
  })
  await transport.start()
  const outcome = await Promise.race([
    transport.request('mcp_status', {}, { timeoutMs: 0.5 }).then(() => 'resolved', err => err.code),
    sleep(80).then(() => 'still-waiting'),
  ])
  await transport.close({ graceMs: 50 })
  assert.equal(outcome, 'still-waiting')
})
