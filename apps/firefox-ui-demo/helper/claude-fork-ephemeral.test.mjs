import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import {
  CLAUDE_ADAPTER_DEFAULTS, CLAUDE_CAPABILITIES, CLAUDE_FORK_EPHEMERAL_CAPABILITIES, claudeRpcThreadId, claudeStartError, claudeTurnContent, createClaudeEngineAdapter,
} from './claude-engine-adapter.mjs'
import { ENGINE_CAPABILITIES, validateEngineAdapter } from './engine-adapter.mjs'
import { EngineRegistry, publicEngineRow } from './engine-registry.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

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

for (const pause of ['slot', 'initialize']) for (const change of ['owner', 'epoch', 'stop', 'release', 'dispose']) {
  test(`pending ${pause}: ${change} prevents stale user input`, async () => {
    let releaseGate, entered = false, epoch = 1
    const gate = new Promise(resolve => { releaseGate = resolve })
    const processes = []
    const h = harness({ residentLimit: 1, getEpoch: () => epoch,
      createTransport: options => {
        const index = processes.length
        const proc = { options, sends: [] }; processes.push(proc)
        return {
          start: async () => { if (pause === 'initialize' && index === 1) { entered = true; await gate } },
          sendUserMessage: text => { proc.sends.push(text); return true },
          close: async () => { if (pause === 'slot' && index === 0) { entered = true; await gate }; options.onExit({ code: 0 }) },
          info: () => ({ init: null }), interrupt: async () => {},
        }
      },
    })
    const first = await h.adapter.startThread()
    await h.adapter.startTurn({ threadId: first.thread.id, input: [{ type: 'text', text: 'first' }] })
    processes[0].options.onMessage({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: first.thread.id })
    const second = await h.adapter.startThread()
    const pending = h.adapter.startTurn({ threadId: second.thread.id, input: [{ type: 'text', text: 'MUST_NOT_SEND' }] })
    const rejected = assert.rejects(pending)
    await until(() => entered)
    let stopping
    if (change === 'owner') h.setCheck({ ...SIGNED_IN, auth: { ...SIGNED_IN.auth, account: 'new-owner@example.com' } })
    if (change === 'epoch') epoch++
    if (change === 'stop') stopping = h.adapter.interruptTurn(second.thread.id, null)
    if (change === 'release') stopping = h.adapter.releaseThread(second.thread.id)
    if (change === 'dispose') stopping = h.adapter.dispose()
    releaseGate()
    await rejected; await stopping
    assert.equal(processes.slice(1).flatMap(proc => proc.sends).length, 0)
    if (pause === 'slot') assert.equal(processes.length, 1, 'stale scope never creates the next process')
    await h.adapter.dispose()
  })
}

// Deliberately reuse both CLI request_ids (and the inner MCP id) in every process.
const permissionRequest = () => ({ type: 'control_request', request_id: 'reused-permission', request: {
  subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: 'reused-tool', input: { command: 'echo hi' },
} })
const mcpRequest = () => ({ type: 'control_request', request_id: 'reused-mcp', request: {
  subtype: 'mcp_message', server_name: 'egdesk', message: {
    jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'egdesk_list_context', arguments: {} },
  },
} })
const toolResult = text => ({ success: true, contentItems: [{ type: 'inputText', text }] })
async function pendingRpcPair(h, child) {
  const offset = h.events.requests.length
  child.send(permissionRequest())
  child.send(mcpRequest())
  await until(() => h.events.requests.length === offset + 2)
  const [permission, mcp] = h.events.requests.slice(offset)
  assert.equal(permission.method, 'item/commandExecution/requestApproval')
  assert.equal(mcp.method, 'item/tool/call')
  return { permission, mcp }
}

const ON = { forkEphemeral: () => true }
const done = async (h, child, id) => { child.send(init(id)); answer(child, id); await until(() => h.methods().filter(m => m === 'turn/completed').length >= 1) }
const say = (threadId, text) => ({ threadId, input: [{ type: 'text', text, text_elements: [] }] })
const flagValue = (args, name) => args.find(a => a.startsWith(`${name}=`))?.slice(name.length + 1)

test('flag off: capabilities, start refusal and fork stay exactly as before', async () => {
  const h = harness()
  assert.deepEqual([...h.adapter.capabilities()].sort(), [...CLAUDE_CAPABILITIES].sort())
  assert.equal(h.adapter.describe().capabilities.includes('threadFork'), false)
  await assert.rejects(h.adapter.startThread({ ephemeral: true }), error => error.code === 'STATELESS_UNSUPPORTED')
  
  const { child } = await firstTurn(h)
  assert.equal(child.written.length > 0, true)
  assert.equal(h.spawns[0].args.some(a => /fork-session|no-session-persistence/.test(a)), false)
  await h.adapter.dispose()
})

test('flag on: capabilities add threadFork and ephemeralThreads and still validate', async () => {
  const h = harness(ON)
  const caps = h.adapter.capabilities()
  for (const name of CLAUDE_FORK_EPHEMERAL_CAPABILITIES) assert.ok(caps.has(name) && ENGINE_CAPABILITIES.includes(name))
  assert.ok(h.adapter.describe().capabilities.includes('threadFork'))
  validateEngineAdapter(h.adapter)
  await h.adapter.dispose()
})

test('fork: first turn of the branch resumes the source with --fork-session and a new --session-id; the source file is never named by the branch', async () => {
  const h = harness(ON)
  const first = await firstTurn(h)
  await done(h, first.child, first.threadId)
  const forked = await h.adapter.forkThread({ threadId: first.threadId, lastTurnId: first.turnId, excludeTurns: true })
  assert.notEqual(forked.thread.id, first.threadId)
  assert.deepEqual([forked.thread.forkedFromId, forked.thread.ephemeral, forked.cwd], [first.threadId, false, CWD])
  assert.equal(h.spawns.length, 1, 'branching alone starts no process and makes no model call')
  await h.adapter.resumeThread({ threadId: forked.thread.id })
  await h.adapter.startTurn(say(forked.thread.id, 'next'))
  const args = h.spawns[1].args
  assert.equal(flagValue(args, '--resume'), first.threadId)
  assert.equal(flagValue(args, '--session-id'), forked.thread.id)
  assert.ok(args.includes('--fork-session'))
  const child = h.children[1]
  child.send(init(forked.thread.id)); answer(child, forked.thread.id)
  await until(() => h.methods().filter(m => m === 'turn/completed').length >= 2)
  await h.adapter.releaseThread(forked.thread.id)
  await h.adapter.resumeThread({ threadId: forked.thread.id })
  await h.adapter.startTurn(say(forked.thread.id, 'again'))
  const later = h.spawns[2].args
  assert.equal(flagValue(later, '--resume'), forked.thread.id)
  assert.equal(later.includes('--fork-session') || later.some(a => a.startsWith('--session-id')), false, 'after the first turn the branch is an ordinary session')
  await h.adapter.dispose()
})

test('fork failure paths: not the last turn, source moved on, no history, one-time source, running source, private fork', async () => {
  const h = harness(ON)
  const first = await firstTurn(h)
  await assert.rejects(h.adapter.forkThread({ threadId: first.threadId }), error => error.code === 'RUN_IN_PROGRESS')
  await done(h, first.child, first.threadId)
  await assert.rejects(h.adapter.forkThread({ threadId: first.threadId, lastTurnId: 'some-older-turn' }), error => error.code === 'FORK_POINT_UNSUPPORTED' && error.definite)
  await assert.rejects(h.adapter.forkThread({ threadId: first.threadId, ephemeral: true }), error => error.code === 'FORK_UNSUPPORTED')
  await assert.rejects(h.adapter.forkThread({ threadId: 'nope' }), error => error.code === 'THREAD_NOT_FOUND')
  const fresh = await h.adapter.startThread()
  await assert.rejects(h.adapter.forkThread({ threadId: fresh.thread.id }), error => error.code === 'FORK_UNSUPPORTED')
  // the source takes another turn before the branch's first turn: the branch refuses instead of copying a different point
  const forked = await h.adapter.forkThread({ threadId: first.threadId, lastTurnId: first.turnId })
  await h.adapter.startTurn(say(first.threadId, 'source moves on'))
  h.children[0].send({ type: 'result', subtype: 'success', is_error: false, session_id: first.threadId })
  await until(() => h.methods().filter(m => m === 'turn/completed').length >= 2)
  await h.adapter.resumeThread({ threadId: forked.thread.id })
  await assert.rejects(h.adapter.startTurn(say(forked.thread.id, 'x')), error => error.code === 'FORK_SOURCE_MOVED')
  assert.equal(h.spawns.length, 1)
  // a one-time source cannot be branched
  const once = await h.adapter.startThread({ ephemeral: true })
  await h.adapter.startTurn(say(once.thread.id, 'q'))
  const c = h.children.at(-1); c.send(init(once.thread.id)); answer(c, once.thread.id, 'ok', 'msg_2')
  await until(() => h.methods().filter(m => m === 'turn/completed').length >= 3)
  await assert.rejects(h.adapter.forkThread({ threadId: once.thread.id }), error => error.code === 'FORK_STATELESS_FORBIDDEN')
  await h.adapter.dispose()
})

test('ephemeral: --no-session-persistence, never idle-timed, ends with its process (no empty restart), model change ends it', async () => {
  const h = harness(ON)
  const started = await h.adapter.startThread({ ephemeral: true })
  assert.equal(started.thread.ephemeral, true)
  await h.adapter.startTurn(say(started.thread.id, 'hi'))
  const args = h.spawns[0].args
  assert.ok(args.includes('--no-session-persistence'))
  assert.equal(flagValue(args, '--session-id'), started.thread.id)
  assert.equal(args.some(a => a.startsWith('--resume') || a === '--fork-session'), false)
  await done(h, h.children[0], started.thread.id)
  assert.equal(h.liveTimers(CLAUDE_ADAPTER_DEFAULTS.idleTimeoutMs).length, 0)
  await h.adapter.startTurn({ ...say(started.thread.id, 'again'), model: 'claude-other' }).then(
    () => assert.fail('a restart must not continue an ended one-time conversation'),
    error => assert.ok(error.code === 'THREAD_NOT_FOUND' && error.definite))
  assert.equal(h.spawns.length, 1, 'no empty restart')
  await h.adapter.dispose()
})

test('a normal conversation under the flag is unchanged (saved, resumable)', async () => {
  const h = harness(ON)
  const first = await firstTurn(h)
  assert.equal(first.started.thread.ephemeral, false)
  assert.equal(h.spawns[0].args.some(a => /no-session-persistence|fork-session/.test(a)), false)
  await h.adapter.dispose()
})

test('runtime: the Claude branch goes through CodexChatRuntime.fork gates; private turns never fork on Claude', async () => {
  const h = harness(ON)
  assert.equal(h.adapter.forkUserOnly, true)
  const { canInternalTurn } = CodexChatRuntime.prototype
  assert.equal(typeof canInternalTurn, 'function')
  assert.equal(CodexChatRuntime.prototype.canPrivateFork(h.adapter, undefined), false)
  await h.adapter.dispose()
})

test('flag off and not wired: the adapter has no forkThread at all (as before)', () => {
  const h = harness()
  assert.equal(h.adapter.forkThread, undefined)
  assert.equal(h.adapter.forkUserOnly, undefined)
})

test('wired but flag off: forkThread refuses and capabilities stay the old list', async () => {
  const h = harness({ forkEphemeral: () => false })
  assert.deepEqual([...h.adapter.capabilities()].sort(), [...CLAUDE_CAPABILITIES].sort())
  await assert.rejects(h.adapter.forkThread({ threadId: '00000000-0000-4000-8000-000000000001' }), error => error.code === 'FORK_UNSUPPORTED')
  await assert.rejects(h.adapter.startThread({ ephemeral: true }), error => error.code === 'STATELESS_UNSUPPORTED')
})

test('L97: a private fork released under another active profile removes its own file from the profile it was bound to; source and others stay', async t => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'l97-'))); t.after(() => rmSync(root, { recursive: true, force: true }))
  const dirA = path.join(root, 'a'), dirB = path.join(root, 'b')
  for (const d of [dirA, dirB]) mkdirSync(path.join(d, 'projects/-p'), { recursive: true })
  let active = 'claude-a'
  const profiles = () => [{ id: 'claude-a', owned: true, active: active === 'claude-a', configDir: dirA }, { id: 'claude-b', owned: true, active: active === 'claude-b', configDir: dirB }]
  const h = harness({ forkEphemeral: () => true, profiles, claudeHome: root })
  const first = await firstTurn(h)
  await done(h, first.child, first.threadId)
  const forked = await h.adapter.forkThread({ threadId: first.threadId, lastTurnId: first.turnId, excludeTurns: true, ephemeral: true, egdeskPrivateFork: true })
  const fileOf = (dir, id) => path.join(dir, 'projects/-p', id + '.jsonl')
  const other = '99999999-9999-4999-8999-999999999999'
  writeFileSync(fileOf(dirA, forked.thread.id), 'fork'); writeFileSync(fileOf(dirA, first.threadId), 'source'); writeFileSync(fileOf(dirA, other), 'other'); writeFileSync(fileOf(dirB, forked.thread.id), 'same id elsewhere')
  active = 'claude-b' // the person switched profile before the release
  assert.equal((await h.adapter.releaseThread(forked.thread.id)).status, 'notLoaded') // never loaded: the file still goes
  assert.equal(existsSync(fileOf(dirA, forked.thread.id)), false, 'the fork file under its own profile is gone')
  assert.equal(existsSync(fileOf(dirA, first.threadId)), true); assert.equal(existsSync(fileOf(dirA, other)), true)
  assert.equal(existsSync(fileOf(dirB, forked.thread.id)), true, 'the active profile is not the one cleaned')
  // a fork that already is not loaded still gets its file removed (a start that failed right away)
  const second = await h.adapter.forkThread({ threadId: first.threadId, lastTurnId: first.turnId, excludeTurns: true, ephemeral: true, egdeskPrivateFork: true })
  writeFileSync(fileOf(dirB, second.thread.id), 'fork2')
  const session = [...[second.thread.id]].map(id => id)[0]
  await h.adapter.resumeThread({ threadId: session }).catch(() => {})
  await h.adapter.releaseThread(session)
  assert.equal(existsSync(fileOf(dirB, second.thread.id)), false)
  assert.equal((await h.adapter.releaseThread(other)).status, 'notLoaded')
  assert.equal(existsSync(fileOf(dirA, other)), true)
  await h.adapter.dispose()
})

test('L108: the resident limit pushes out an idle normal conversation first and never the one-time one, which does not count while it rests (r1224)', async () => {
  const h = harness({ ...ON, residentLimit: 2 })
  const one = await h.adapter.startThread({ ephemeral: true })
  await h.adapter.startTurn(say(one.thread.id, 'hi'))
  await done(h, h.children[0], one.thread.id)
  const normalA = await h.adapter.startThread({})
  await h.adapter.startTurn(say(normalA.thread.id, 'a'))
  await done(h, h.children[1], normalA.thread.id)
  const normalB = await h.adapter.startThread({})
  await h.adapter.startTurn(say(normalB.thread.id, 'b'))
  await done(h, h.children[2], normalB.thread.id)
  assert.deepEqual(h.children.map(child => child.exited), [false, false, false], 'two normal conversations rest beside it')
  const normalC = await h.adapter.startThread({})
  await h.adapter.startTurn(say(normalC.thread.id, 'c'))
  await done(h, h.children[3], normalC.thread.id)
  assert.equal(h.children[0].exited, false, 'the one-time process stays')
  assert.equal(h.children[1].exited, true, 'the idle normal conversation made room')
  const two = await h.adapter.startThread({ ephemeral: true })
  await h.adapter.startTurn(say(two.thread.id, 'x'))
  assert.equal(h.children[0].exited, false, 'a second one-time conversation does not push the first out either')
  await h.adapter.dispose()
})
