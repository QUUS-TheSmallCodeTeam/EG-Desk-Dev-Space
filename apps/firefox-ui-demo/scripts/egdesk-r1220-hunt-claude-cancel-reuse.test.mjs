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
  child.written = []
  child.exited = false
  let buffer = ''
  child.stdin.setEncoding('utf8')
  child.stdin.on('data', data => {
    buffer += data
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, idx))
      buffer = buffer.slice(idx + 1)
      child.written.push(msg)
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

test('F1-1: cancelled async control handler cannot hijack or error a reused request_id', async () => {
  const child = fakeChild()
  let releaseFirst
  let callNum = 0
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    controlHandlers: {
      can_use_tool: async () => {
        const mine = ++callNum
        if (mine === 1) {
          await new Promise(resolve => { releaseFirst = resolve })
          return { response: { behavior: 'deny', message: 'stale-first' } }
        }
        return undefined // second request awaits respondControl()
      },
    },
  })
  await transport.start()
  const send = obj => child.stdout.write(JSON.stringify(obj) + '\n')
  send({ type: 'control_request', request_id: 'reuse-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
  await sleep(10)
  send({ type: 'control_cancel_request', request_id: 'reuse-1' })
  send({ type: 'control_request', request_id: 'reuse-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
  await sleep(10)
  const before = child.written.length
  releaseFirst()
  await sleep(15)
  assert.equal(child.written.slice(before).length, 0)
  assert.equal(transport.info().pendingIncoming, 1)
  assert.equal(transport.respondControl('reuse-1', { response: { behavior: 'allow', updatedInput: {} } }), true)
  await sleep(10)
  await transport.close({ graceMs: 50 })
})

test('F1-1: cancelled async control handler rejection does not send error for a reused request_id', async () => {
  const child = fakeChild()
  let rejectFirst
  let callNum = 0
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    controlHandlers: {
      can_use_tool: async () => {
        const mine = ++callNum
        if (mine === 1) {
          await new Promise((_, reject) => { rejectFirst = reject })
        }
        return undefined
      },
    },
  })
  await transport.start()
  const send = obj => child.stdout.write(JSON.stringify(obj) + '\n')
  send({ type: 'control_request', request_id: 'reuse-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
  await sleep(10)
  send({ type: 'control_cancel_request', request_id: 'reuse-2' })
  send({ type: 'control_request', request_id: 'reuse-2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } })
  await sleep(10)
  const before = child.written.length
  rejectFirst(new Error('stale failure'))
  await sleep(15)
  assert.equal(child.written.slice(before).length, 0)
  assert.equal(transport.info().pendingIncoming, 1)
  await transport.close({ graceMs: 50 })
})
