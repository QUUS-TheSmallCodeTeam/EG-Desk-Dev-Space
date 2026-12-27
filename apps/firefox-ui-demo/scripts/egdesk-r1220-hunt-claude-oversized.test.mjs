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

test('oversized duplicate control_request does not write an error for an active incoming request', async () => {
  const child = fakeChild()
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    limits: { maxLineChars: 200 },
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    controlHandlers: { can_use_tool: () => undefined },
  })
  await transport.start()
  child.stdout.write(JSON.stringify({ type: 'control_request', request_id: 'dup-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n')
  await sleep(10)
  const before = child.written.length
  child.stdout.write(`{"type":"control_request","request_id":"dup-1","request":{"subtype":"can_use_tool","input":{"x":"${'a'.repeat(300)}"}}}\n`)
  await sleep(10)
  assert.equal(child.written.slice(before).length, 0)
  assert.equal(transport.stats().duplicateControl, 1)
  assert.equal(transport.info().pendingIncoming, 1)
  assert.equal(transport.respondControl('dup-1', { response: { behavior: 'allow', updatedInput: {} } }), true)
  await sleep(10)
  await transport.close({ graceMs: 50 })
})

test('oversized control_response rejects its matching outgoing request immediately with CLAUDE_LINE_TOO_LONG', async () => {
  const child = fakeChild()
  const notices = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    limits: { maxLineChars: 150 },
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    onNotice: n => notices.push(n),
  })
  await transport.start()
  const startedAt = Date.now()
  const pending = transport.request('mcp_status', {}, { timeoutMs: 2000 })
  await sleep(10)
  const reqId = child.written.at(-1).request_id
  child.stdout.write(`{"type":"control_response","response":{"subtype":"success","request_id":"${reqId}","response":{"big":"${'x'.repeat(300)}"}}}\n`)
  await assert.rejects(pending, err => err.code === 'CLAUDE_LINE_TOO_LONG' && err.subtype === 'mcp_status')
  assert.ok(Date.now() - startedAt < 500)
  assert.ok(notices.some(n => n.code === 'CLAUDE_LINE_TOO_LONG'))
  await transport.close({ graceMs: 50 })
})
