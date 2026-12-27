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

test('unterminated final stderr line is flushed and delivered on process exit', async () => {
  const child = fakeChild()
  const stderr = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    onStderr: line => stderr.push(line),
  })
  await transport.start()
  child.stderr.write('final crash message without newline')
  child.exit(1, null)
  await sleep(20)
  assert.deepEqual(stderr, ['final crash message without newline'])
  assert.equal(transport.stats().stderrLines, 1)
})
