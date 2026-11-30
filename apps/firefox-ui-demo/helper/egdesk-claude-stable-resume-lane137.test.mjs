import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
const EXE = '/Users/test/.local/bin/claude'
const CWD = '/Users/test/project'
const BASE_ENV = Object.freeze({ HOME: '/Users/test', PATH: '/usr/bin:/bin', USER: 'test', LANG: 'ko_KR.UTF-8' })
const SIGNED_IN = Object.freeze({
  installed: true, version: '2.1.300', versionStatus: 'untested', checkedAt: 1,
  auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max', account: 'Owner@Example.com', planType: 'max' },
})
const TOOL_SPECS = [{ type: 'function', name: 'egdesk_list_context', description: 'List context', inputSchema: { type: 'object', properties: {} } }]

const tick = () => new Promise(resolve => setImmediate(resolve))
async function until(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting')
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}
// L137: EGDESK_CLAUDE_STABLE_RESUME. A resume that rebuilds equal tool content keeps the live ordinary process; real changes still restart. Fake children only.
// A fake `claude`: stdin lines land in child.written; child.send writes a stdout line.
function fakeChild({ answerInterrupt = true } = {}) {
  const child = new EventEmitter()
  child.pid = 4000 + Math.floor(Math.random() * 1000)
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.written = []
  child.exited = false
  let buffer = ''
  child.stdin.setEncoding('utf8')
  child.stdin.on('data', data => {
    buffer += data
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const message = JSON.parse(buffer.slice(0, index))
      buffer = buffer.slice(index + 1)
      child.written.push(message)
      const subtype = message.type === 'control_request' ? message.request.subtype : null
      if (subtype === 'initialize' || (subtype === 'interrupt' && answerInterrupt)) {
        child.send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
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
  child.send = message => child.stdout.write(JSON.stringify(message) + '\n')
  child.userLines = () => child.written.filter(message => message.type === 'user')
  child.controlResponses = () => child.written.filter(message => message.type === 'control_response')
  return child
}

const init = (sessionId, extra = {}) => ({
  type: 'system', subtype: 'init', session_id: sessionId, model: 'claude-test', cwd: CWD, claude_code_version: '2.1.300',
  permissionMode: 'manual', apiKeySource: 'none', tools: ['Read', 'Bash', 'mcp__egdesk__egdesk_list_context'], mcp_servers: [{ name: 'egdesk', status: 'connected' }],
  capabilities: ['interrupt_receipt_v1'], ...extra,
})
// One streamed answer and the result, as `claude -p --output-format stream-json --include-partial-messages` writes it.
function answer(child, sessionId, text = 'ok', messageId = 'msg_1') {
  child.send({ type: 'stream_event', session_id: sessionId, parent_tool_use_id: null, event: { type: 'message_start', message: { id: messageId } } })
  child.send({ type: 'stream_event', session_id: sessionId, parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
  child.send({ type: 'stream_event', session_id: sessionId, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } })
  child.send({ type: 'assistant', session_id: sessionId, parent_tool_use_id: null, message: { id: messageId, role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 3, output_tokens: 1 } } })
  child.send({ type: 'stream_event', session_id: sessionId, parent_tool_use_id: null, event: { type: 'content_block_stop', index: 0 } })
  child.send({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, duration_ms: 12, usage: { input_tokens: 3, output_tokens: 1 } })
}

function harness({ check = SIGNED_IN, env = BASE_ENV, childOptions = {}, createAdapter = createClaudeEngineAdapter, ...options } = {}) {
  const children = [], spawns = [], timers = []
  let current = check
  let ids = 0
  const statusChanges = { count: 0 }
  const adapter = createAdapter({
    snapshot: () => current, refreshStatus: async () => current,
    env, platform: 'darwin', defaultCwd: CWD,
    resolveExecutable: () => EXE,
    randomUUID: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer },
    clearTimer: timer => { if (timer) timer.cleared = true },
    onStatusChange: () => { statusChanges.count++ },
    transportOptions: {
      managedMcpConfig: false,
      spawnImpl: (file, args, opts) => {
        const child = fakeChild(childOptions)
        children.push(child)
        spawns.push({ file, args, opts })
        process.nextTick(() => child.emit('spawn'))
        return child
      },
      execFileImpl: (file, args, opts, callback) => process.nextTick(() => callback(null, '2.1.300 (Claude Code)\n', '')),
      timeouts: { closeGraceMs: 200, closeTermMs: 100, closeKillMs: 100, exitCloseFallbackMs: 50 },
    },
    ...options,
  })
  const events = { notifications: [], requests: [], connections: [] }
  adapter.subscribe({
    notification: (engineId, message) => { assert.equal(engineId, 'claude'); events.notifications.push(message) },
    serverRequest: (engineId, message) => events.requests.push(message),
    connection: (engineId, state) => events.connections.push(state),
  })
  const methods = () => events.notifications.map(message => message.method)
  const liveTimers = ms => timers.filter(timer => !timer.cleared && (ms === undefined || timer.ms === ms))
  return { adapter, children, spawns, events, methods, timers, liveTimers, statusChanges, setCheck: next => { current = next } }
}

async function firstTurn(h, params = {}, text = 'Reply with exactly: ok') {
  const started = await h.adapter.startThread({ dynamicTools: TOOL_SPECS, ...params })
  const turn = await h.adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId: 'req-1' })
  return { threadId: started.thread.id, turnId: turn.turn.id, child: h.children.at(-1), started, turn }
}


const clone = v => JSON.parse(JSON.stringify(v))
async function live(stable, extra = {}) {
  const h = harness({ ...(stable === null ? {} : { stableResume: () => stable }), onProcessEnd: info => h.ends.push(info), ...extra })
  h.ends = []
  const first = await firstTurn(h, extra.start ?? {})
  first.child.send(init(first.threadId))
  answer(first.child, first.threadId)
  await until(() => h.methods().includes('turn/completed'))
  return { h, ...first }
}
const second = async (h, threadId, resume) => {
  await h.adapter.resumeThread({ threadId, ...resume })
  await h.adapter.startTurn({ threadId, input: [{ type: 'text', text: 'again' }] })
}
const toolB = [{ type: 'function', name: 'egdesk_other', description: 'x', inputSchema: { type: 'object', properties: {} } }]

test('L137 flag on: equal tool content in a new array keeps the process (no restart, no resume_flags)', async () => {
  const { h, threadId, child } = await live(true)
  await second(h, threadId, { dynamicTools: clone(TOOL_SPECS) })
  assert.equal(h.spawns.length, 1); assert.equal(child.exited, false)
  assert.deepEqual(h.ends.filter(e => e.reason === 'resume_flags'), [])
})
test('L137 flag on: key order inside a tool does not matter, tool order does', async () => {
  const two = [TOOL_SPECS[0], toolB[0]]
  const { h, threadId, child } = await live(true, { start: { dynamicTools: two } })
  await h.adapter.resumeThread({ threadId, dynamicTools: [{ inputSchema: { properties: {}, type: 'object' }, description: 'x', name: 'egdesk_other', type: 'function' }, ...[]].length ? [two[0], { inputSchema: { properties: {}, type: 'object' }, description: 'x', name: 'egdesk_other', type: 'function' }] : [] })
  assert.equal(child.exited, false)
  await h.adapter.resumeThread({ threadId, dynamicTools: [two[1], two[0]] })
  await until(() => child.exited)
  assert.ok(h.ends.some(e => e.reason === 'resume_flags'))
})
test('L137 flag on: one tool changed restarts with resume_flags', async () => {
  const { h, threadId, child } = await live(true)
  await second(h, threadId, { dynamicTools: [...clone(TOOL_SPECS), ...toolB] })
  assert.equal(child.exited, true); assert.equal(h.spawns.length, 2)
  assert.ok(h.ends.some(e => e.kind === 'ordinary' && e.reason === 'resume_flags'))
})
test('L137 flag on: changed instructions restart', async () => {
  const { h, threadId, child } = await live(true)
  await second(h, threadId, { dynamicTools: clone(TOOL_SPECS), developerInstructions: 'New persona' })
  assert.equal(child.exited, true); assert.equal(h.spawns.length, 2)
  assert.ok(h.spawns[1].args.includes('--append-system-prompt=New persona'))
})
test('L137 flag on: model change restarts', async () => {
  const { h, threadId, child } = await live(true)
  await h.adapter.resumeThread({ threadId, dynamicTools: clone(TOOL_SPECS), model: 'claude-other' })
  assert.equal(child.exited, true)
})
test('L137 flag off or absent: the same content in a new array still restarts (as before)', async () => {
  for (const stable of [false, null]) {
    const { h, threadId, child } = await live(stable)
    await second(h, threadId, { dynamicTools: clone(TOOL_SPECS) })
    assert.equal(child.exited, true); assert.equal(h.spawns.length, 2)
    assert.ok(h.ends.some(e => e.reason === 'resume_flags'))
  }
})
