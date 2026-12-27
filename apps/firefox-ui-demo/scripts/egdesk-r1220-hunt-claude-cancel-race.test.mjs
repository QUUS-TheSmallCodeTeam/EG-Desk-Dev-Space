import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createClaudeTransport } from '../helper/claude-engine-transport.mjs'
import { createClaudeEngineAdapter } from '../helper/claude-engine-adapter.mjs'

const EXE = '/fixture/bin/claude'
const CWD = '/fixture/project'
const BASE_ENV = Object.freeze({ HOME: '/fixture/home', PATH: '/usr/bin:/bin', USER: 'test' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'owner\x40example.com', planType: 'max' },
})
const TOOL_SPECS = [{ type: 'function', name: 'egdesk_list_context', description: 'List', inputSchema: { type: 'object', properties: {} } }]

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

test('control_request cancelled in the same chunk never invokes its handler', async () => {
  const child = fakeChild()
  const calls = []
  const cancels = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    controlHandlers: {
      can_use_tool: (req, ctx) => {
        calls.push({ requestId: ctx.requestId, aborted: ctx.signal.aborted })
        return { serverRequest: { id: 'x' } }
      },
    },
    onControlCancel: (requestId, subtype, reason) => cancels.push({ requestId, subtype, reason }),
  })
  await transport.start()
  child.stdout.write(
    JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n' +
    JSON.stringify({ type: 'control_cancel_request', request_id: 'r1' }) + '\n',
  )
  await sleep(20)
  await transport.close({ graceMs: 50 })
  assert.deepEqual(cancels, [{ requestId: 'r1', subtype: 'can_use_tool', reason: 'cancelled' }])
  assert.deepEqual(calls, [])
})

test('control_request followed by immediate exit never invokes its handler', async () => {
  const child = fakeChild()
  const calls = []
  const cancels = []
  const transport = createClaudeTransport({
    executablePath: EXE, cwd: CWD, env: BASE_ENV, platform: 'darwin', managedMcpConfig: false, version: '2.1.300',
    spawnImpl: () => { process.nextTick(() => child.emit('spawn')); return child },
    controlHandlers: {
      can_use_tool: (req, ctx) => {
        calls.push({ requestId: ctx.requestId, aborted: ctx.signal.aborted })
        return { serverRequest: { id: 'x' } }
      },
    },
    onControlCancel: (requestId, subtype, reason) => cancels.push({ requestId, subtype, reason }),
  })
  await transport.start()
  child.stdout.write(JSON.stringify({ type: 'control_request', request_id: 'r2', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {} } }) + '\n')
  child.emit('close', 1, null)
  await sleep(20)
  assert.deepEqual(cancels, [{ requestId: 'r2', subtype: 'can_use_tool', reason: 'exit' }])
  assert.deepEqual(calls, [])
})

test('adapter emits no zombie approval and still arms idle timer when request+cancel share a chunk', async () => {
  const children = []
  const serverRequests = []
  const timers = []
  let ids = 0
  const adapter = createClaudeEngineAdapter({
    snapshot: () => SIGNED_IN, refreshStatus: async () => SIGNED_IN,
    env: BASE_ENV, platform: 'darwin', defaultCwd: CWD, resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: t => { if (t) t.cleared = true },
    transportOptions: {
      managedMcpConfig: false,
      spawnImpl: () => { const c = fakeChild(); children.push(c); process.nextTick(() => c.emit('spawn')); return c },
      execFileImpl: (f, a, o, cb) => process.nextTick(() => cb(null, '2.1.300\n', '')),
    },
  })
  adapter.subscribe({ serverRequest: (_, req) => serverRequests.push(req) })
  const started = await adapter.startThread({ dynamicTools: TOOL_SPECS })
  await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  children[0].stdout.write(
    JSON.stringify({ type: 'control_request', request_id: 'perm-z', request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'tu-z', input: { command: 'ls' } } }) + '\n' +
    JSON.stringify({ type: 'control_cancel_request', request_id: 'perm-z' }) + '\n' +
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: started.thread.id }) + '\n',
  )
  await sleep(30)
  const liveIdleTimers = timers.filter(t => !t.cleared && t.ms === 300_000).length
  await adapter.dispose()
  assert.equal(serverRequests.length, 0)
  assert.equal(liveIdleTimers, 1)
})
