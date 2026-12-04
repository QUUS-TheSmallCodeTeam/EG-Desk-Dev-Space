import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import readline from 'node:readline'
import {
  ANTIGRAVITY_ENGINE_ID,
  ANTIGRAVITY_MIN_VERSION,
  antigravityLoginTerminalCommand,
  createAntigravityEngineStatus,
  isAntigravityEngineEnabled,
  parseAntigravityModels,
  parseAntigravityVersion,
  probeAntigravityEngine,
  resolveAntigravityExecutable,
} from './antigravity-engine-auth.mjs'
import {
  ANTIGRAVITY_CAPABILITIES,
  antigravityRpcThreadId,
  createAntigravityEngineAdapter,
} from './antigravity-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

const NODE_BIN = process.execPath
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix))
}

// In-process stub ACP server driven by JSON-RPC 2.0 over stdio PassThrough
// streams (compatible with gate-d.sh guard.mjs which blocks child_process.spawn).
// Controlled by prompt text commands so one lightweight server covers streaming,
// multi-turn reuse, session/load, model switch, cancel, permissions, and errors.
function createStubAcpSpawn() {
  return function stubSpawn(_file, _args, opts = {}) {
    const mode = opts?.env?.STUB_ACP_MODE || 'normal'
    const loadSupported = mode !== 'no-load'
    const useConfigFallback = mode === 'config-fallback'

    const models = [
      { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
    ]
    const configOptions = [
      { id: 'model', category: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [
        { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
      ] },
      { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high', options: [
        { value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' },
      ] },
    ]

    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    let closed = false
    const timers = new Set()
    const schedule = (fn, ms) => {
      const id = setTimeout(() => {
        timers.delete(id)
        if (!closed) fn()
      }, ms)
      timers.add(id)
      return id
    }
    const finish = (code, signal = null) => {
      if (closed) return
      closed = true
      for (const id of timers) clearTimeout(id)
      timers.clear()
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, signal))
    }
    child.kill = (signal = 'SIGTERM') => {
      child.killed = true
      finish(null, signal)
      return true
    }

    let sessionSeq = 0
    let currentModelId = 'gemini-4-neon-high'
    const sessions = new Map()
    const pendingPerms = new Map()
    let activeCancel = null
    let reqSeq = 100

    const send = obj => {
      if (!closed) child.stdout.write(JSON.stringify(obj) + '\n')
    }
    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0, null))

    rl.on('line', line => {
      if (closed) return
      const trimmed = line.trim()
      if (!trimmed) return
      let msg
      try { msg = JSON.parse(trimmed) } catch { return }

      if (!msg.method && Object.hasOwn(msg, 'id')) {
        const waiter = pendingPerms.get(msg.id)
        if (waiter) {
          pendingPerms.delete(msg.id)
          waiter(msg)
        }
        return
      }

      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: loadSupported,
              promptCapabilities: { image: true, audio: false, embeddedContext: true },
              sessionCapabilities: loadSupported ? { load: {} } : {},
            },
            agentInfo: { name: 'Stub Antigravity ACP', version: '1.5.24' },
            authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
          },
        })
        return
      }

      if (msg.method === 'session/new') {
        if (mode === 'auth-on-new') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: 401, message: 'Unauthenticated: login required' } })
          return
        }
        const sessionId = 'agy-sess-' + (++sessionSeq)
        sessions.set(sessionId, { turns: 0, modelId: currentModelId, history: [] })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId,
            models: { availableModels: models, currentModelId },
            configOptions,
          },
        })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 0, size: 1048576 } } })
        return
      }

      if (msg.method === 'session/load') {
        const sessionId = msg.params?.sessionId
        if (!loadSupported || sessionId === 'missing-session') {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'Session not found' } })
          return
        }
        sessions.set(sessionId, { turns: 1, modelId: currentModelId, history: ['earlier'] })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'REPLAY_SHOULD_NOT_EMIT' } } } })
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId, models: { availableModels: models, currentModelId }, configOptions },
        })
        return
      }

      if (msg.method === 'session/set_model') {
        if (useConfigFallback) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
          return
        }
        const m = msg.params?.modelId
        if (!models.some(x => x.modelId === m)) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'Model not found: ' + m } })
          return
        }
        currentModelId = m
        const s = sessions.get(msg.params?.sessionId)
        if (s) s.modelId = m
        send({ jsonrpc: '2.0', id: msg.id, result: {} })
        return
      }

      if (msg.method === 'session/set_config_option') {
        const { configId, value, sessionId } = msg.params || {}
        const s = sessions.get(sessionId)
        if (configId === 'model') {
          currentModelId = value
          if (s) s.modelId = value
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { configOptions } })
        return
      }

      if (msg.method === 'session/cancel') {
        if (activeCancel) activeCancel()
        return
      }

      if (msg.method === 'session/prompt') {
        const { sessionId, prompt } = msg.params || {}
        const s = sessions.get(sessionId) || { turns: 0, modelId: currentModelId, history: [] }
        s.turns++
        const text = (Array.isArray(prompt) ? prompt : []).filter(b => b?.type === 'text').map(b => b.text).join('\n')

        if (text.includes('TRIGGER_AUTH_ERROR')) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: 401, message: 'Token expired, please sign in again' } })
          return
        }
        if (text.includes('TRIGGER_QUOTA_ERROR')) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: 429, message: 'RESOURCE_EXHAUSTED: quota exceeded' } })
          return
        }
        if (text.includes('TRIGGER_CRASH')) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial...' } } } })
          schedule(() => finish(7, null), 20)
          return
        }
        if (text.includes('TRIGGER_CANCEL')) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working on it now. ' } } } })
          activeCancel = () => {
            activeCancel = null
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled' } })
          }
          return
        }
        if (text.includes('TRIGGER_PERM_EXEC')) {
          const permId = ++reqSeq
          pendingPerms.set(permId, reply => {
            const outcome = reply.result?.outcome
            const verdict = outcome?.outcome === 'selected' ? outcome.optionId : outcome?.outcome || 'unknown'
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'EXEC_RESULT:' + verdict } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          })
          send({
            jsonrpc: '2.0',
            id: permId,
            method: 'session/request_permission',
            params: {
              sessionId,
              toolCall: { toolCallId: 'tc-exec-1', kind: 'execute', title: 'Run echo hi', rawInput: { command: 'echo hi' } },
              options: [
                { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })
          return
        }
        if (text.includes('TRIGGER_PERM_EDIT')) {
          const permId = ++reqSeq
          pendingPerms.set(permId, reply => {
            const outcome = reply.result?.outcome
            const verdict = outcome?.outcome === 'selected' ? outcome.optionId : outcome?.outcome || 'unknown'
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'EDIT_RESULT:' + verdict } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          })
          send({
            jsonrpc: '2.0',
            id: permId,
            method: 'session/request_permission',
            params: {
              sessionId,
              toolCall: { toolCallId: 'tc-edit-1', kind: 'edit', title: 'Edit note.txt', locations: [{ path: '/tmp/note.txt' }] },
              options: [
                { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })
          return
        }
        if (text.includes('TRIGGER_PERM_UNSUPPORTED')) {
          const permId = ++reqSeq
          pendingPerms.set(permId, reply => {
            const outcome = reply.result?.outcome
            const verdict = outcome?.outcome === 'selected' ? outcome.optionId : outcome?.outcome || 'unknown'
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'UNSUPPORTED_PERM:' + verdict } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          })
          send({
            jsonrpc: '2.0',
            id: permId,
            method: 'session/request_permission',
            params: {
              sessionId,
              toolCall: { toolCallId: 'tc-mystery-1', kind: 'mystery_action', title: 'Secret op' },
              options: [
                { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })
          return
        }
        if (text.includes('TRIGGER_UNSUPPORTED_FS')) {
          const fsId = ++reqSeq
          pendingPerms.set(fsId, reply => {
            const code = reply.error?.code ?? 'no-error'
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FS_ERR:' + code } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          })
          send({ jsonrpc: '2.0', id: fsId, method: 'fs/read_text_file', params: { path: '/etc/passwd' } })
          return
        }

        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'PRIVATE_THOUGHT_DO_NOT_LEAK' } } } })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'plan', entries: [{ content: 'Check greeting', status: 'completed' }] } } })
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } } } })
        schedule(() => {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'turn ' + s.turns + ' [' + s.modelId + ']' } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }, 15)
      }
    })

    return child
  }
}

function readySnapshot(models = [
  { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null },
  { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', isDefault: false, supportedEfforts: [], defaultEffort: null },
]) {
  return {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models,
    checkedAt: Date.now(),
  }
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = predicate()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  throw new Error('Timed out waiting for condition')
}

test('auth & models parsing: version, ANSI spinner models output, login command, and flag gating', async () => {
  assert.equal(isAntigravityEngineEnabled({}), false)
  assert.equal(isAntigravityEngineEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'true' }), false)
  assert.equal(isAntigravityEngineEnabled({ EGDESK_ENGINE_ANTIGRAVITY: 'on' }), true)

  assert.equal(parseAntigravityVersion('1.5.24\n'), '1.5.24')
  assert.equal(parseAntigravityVersion('agy 1.6.0-rc.1'), '1.6.0-rc.1')
  assert.equal(parseAntigravityVersion('garbage'), null)

  const sampleModels = '\r\x1b[2K⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)\ngemini-4-carbon-medium         Gemini 4 Carbon (Medium)\n'
  const parsed = parseAntigravityModels(sampleModels)
  assert.deepEqual(parsed, [
    { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null },
    { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', isDefault: false, supportedEfforts: [], defaultEffort: null },
  ])
  // Piped non-TTY stdout from `agy models` uses a single tab separator
  assert.deepEqual(
    parseAntigravityModels('gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n'),
    parsed,
  )

  const login = antigravityLoginTerminalCommand()
  assert.equal(login.line, 'agy acp --login')
  assert.equal(login.afterward.route, '/engines/antigravity/refresh')

  // Probe states: signedIn, signedOut, notInstalled
  const signedIn = await probeAntigravityEngine({
    resolve: () => '/usr/local/bin/agy',
    run: async (_file, args) => args[0] === '--version'
      ? { status: 0, stdout: '1.5.24\n', stderr: '' }
      : { status: 0, stdout: sampleModels, stderr: '' },
  })
  assert.equal(signedIn.installed, true)
  assert.equal(signedIn.version, '1.5.24')
  assert.equal(signedIn.versionStatus, 'supported')
  assert.equal(signedIn.auth.status, 'signedIn')
  assert.equal(signedIn.models.length, 2)

  const signedOut = await probeAntigravityEngine({
    resolve: () => '/usr/local/bin/agy',
    run: async (_file, args) => args[0] === '--version'
      ? { status: 0, stdout: '1.5.24\n', stderr: '' }
      : { status: 1, stdout: '', stderr: 'Error: not logged in. Please sign in.' },
  })
  assert.equal(signedOut.auth.status, 'signedOut')
  assert.equal(signedOut.models, null)

  const missing = await probeAntigravityEngine({ resolve: () => null })
  assert.equal(missing.installed, false)
  assert.equal(missing.auth, null)

  // resolveAntigravityExecutable honors EGDESK_AGY_BIN
  assert.equal(
    resolveAntigravityExecutable({ EGDESK_AGY_BIN: '/opt/custom/agy' }, { isExecutable: p => p === '/opt/custom/agy', realpath: p => p }),
    '/opt/custom/agy',
  )
  // status coalescing
  let probes = 0
  const status = createAntigravityEngineStatus({ probe: async () => { probes++; return signedIn } })
  await Promise.all([status.refresh(), status.refresh()])
  assert.equal(probes, 1)
  assert.equal(status.snapshot().version, ANTIGRAVITY_MIN_VERSION)
})

test('stub ACP + CodexChatRuntime: session creation, multi-turn reuse, streaming, thought withholding, model switch, and Terms §6 boundaries', async t => {
  const dir = makeTempDir('agy-stub-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = openChatStore({ dataDir: path.join(dir, 'data'), ownerScope: 'agy-test' })
  t.after(() => store.close())

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag })

  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true })
  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createStubAcpSpawn() },
  })
  t.after(() => agy.dispose())

  const registry = new EngineRegistry({ defaultEngineId: 'codex' })
  registry.register(codex)
  registry.register(agy)

  const emitted = []
  const chat = new CodexChatRuntime({ engines: registry, store, requireStore: true, emit: ev => emitted.push(ev) })
  agy.subscribe({
    notification: (_id, msg) => { void chat.handleNotification(msg) },
    serverRequest: (_id, msg) => { void chat.handleServerRequest(msg) },
    connection: (_id, state) => { chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready) },
  })
  chat.setConnection('antigravity', true)

  // Turn 1: creates ACP session and streams chunks
  const run1 = await chat.send({ message: 'Hi there', engineId: 'antigravity', clientThreadId: 'room-1', requestId: 'req-1', cwd: dir })
  assert.equal(run1.conversationId, 'agy-sess-1')
  await waitFor(() => chat.snapshot('agy-sess-1').runs.find(r => r.runId === run1.runId)?.status === 'completed')

  const deltas = emitted.filter(e => e.event === 'message.delta' && e.engineId === 'antigravity').map(e => e.details.delta)
  assert.ok(deltas.length >= 2, 'streamed incrementally in multiple deltas')
  assert.equal(deltas.join(''), 'Hello turn 1 [gemini-4-neon-high]')
  assert.equal(JSON.stringify(emitted).includes('PRIVATE_THOUGHT_DO_NOT_LEAK'), false, 'thought chunks are withheld')

  // Turn 2: reuses the SAME ACP session and switches model via session/set_model
  const run2 = await chat.send({
    message: 'Second turn',
    conversationId: 'agy-sess-1',
    clientThreadId: 'room-1',
    engineId: 'antigravity',
    model: 'gemini-4-carbon-medium',
    requestId: 'req-2',
  })
  assert.equal(run2.conversationId, 'agy-sess-1')
  await waitFor(() => chat.snapshot('agy-sess-1').runs.find(r => r.runId === run2.runId)?.status === 'completed')
  const msg2 = chat.snapshot('agy-sess-1').runs.find(r => r.runId === run2.runId).messages.find(m => m.role === 'assistant')
  assert.equal(msg2.text, 'Hello turn 2 [gemini-4-carbon-medium]')
  assert.equal(agy.stats().residentProcesses, 1, 'same ACP process reused across turns')

  // Terms §6 boundaries: DREAM, internal turns, MemBrain text, dynamic tools, context attachments all blocked
  const storedRun = chat.runFor({ conversationId: 'agy-sess-1', runId: run2.runId, answerId: run2.answerId })
  assert.equal(chat.dreamEligible(storedRun), false)
  assert.equal(await chat.dreamText(storedRun, 'build world'), null)
  assert.equal(chat.canInternalTurn(storedRun), false)
  assert.equal(await chat.internalText(storedRun, 'internal'), null)
  assert.equal(await chat.membrainText(storedRun, 'membrain'), null)
  assert.equal(chat.providerSupportsEngine({ providerId: 'egdesk-browser' }, 'antigravity'), false)
  assert.throws(() => chat.assertEngineContext({ attachments: ['doc-1'] }, 'antigravity'), { code: 'ANTIGRAVITY_CONTEXT_UNSUPPORTED' })
  assert.equal(ANTIGRAVITY_CAPABILITIES.includes('dynamicTools'), false)
})

test('stub ACP: cancel, permissions (approve execute, decline edit, auto-deny unsupported, reject fs/*), and errors (auth, quota, process exit)', async t => {
  const dir = makeTempDir('agy-stub-cases-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag })

  const codex = createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true })
  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createStubAcpSpawn() },
  })
  t.after(() => agy.dispose())

  const registry = new EngineRegistry({ defaultEngineId: 'codex' })
  registry.register(codex)
  registry.register(agy)
  const chat = new CodexChatRuntime({ engines: registry })
  agy.subscribe({
    notification: (_id, msg) => { void chat.handleNotification(msg) },
    serverRequest: (_id, msg) => { void chat.handleServerRequest(msg) },
    connection: (_id, state) => { chat.setConnection(ANTIGRAVITY_ENGINE_ID, state.ready) },
  })
  chat.setConnection('antigravity', true)

  // 1. Cancel via session/cancel
  const cancelRun = await chat.send({ message: 'TRIGGER_CANCEL', engineId: 'antigravity', cwd: dir })
  await waitFor(() => chat.snapshot(cancelRun.conversationId).runs.find(r => r.runId === cancelRun.runId)?.messages.some(m => m.text.includes('Working')))
  await chat.interrupt(cancelRun)
  const afterCancel = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === cancelRun.runId)
    return r?.status === 'interrupted' ? r : null
  })
  assert.equal(afterCancel.status, 'interrupted')

  // 2. Permission: execute -> EG-Desk approval card -> accept -> allow-once
  const execRun = await chat.send({ message: 'TRIGGER_PERM_EXEC', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const execApproval = await waitFor(() => chat.snapshot(cancelRun.conversationId).runs.find(r => r.runId === execRun.runId)?.pendingApprovals?.[0])
  assert.equal(execApproval.kind, 'commandExecution')
  assert.equal(execApproval.command, 'echo hi')
  assert.deepEqual(execApproval.choices, ['accept', 'decline', 'cancel'])
  await chat.replyApproval({ ...execRun, approvalId: execApproval.approvalId, decision: 'accept' })
  const execDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === execRun.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.equal(execDone.messages.find(m => m.role === 'assistant')?.text, 'EXEC_RESULT:allow-once')

  // 3. Permission: edit -> EG-Desk approval card -> decline -> reject-once
  const editRun = await chat.send({ message: 'TRIGGER_PERM_EDIT', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const editApproval = await waitFor(() => chat.snapshot(cancelRun.conversationId).runs.find(r => r.runId === editRun.runId)?.pendingApprovals?.[0])
  assert.equal(editApproval.kind, 'fileChange')
  await chat.replyApproval({ ...editRun, approvalId: editApproval.approvalId, decision: 'decline' })
  const editDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === editRun.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.equal(editDone.messages.find(m => m.role === 'assistant')?.text, 'EDIT_RESULT:reject-once')

  // 4. Permission: unsupported kind -> safely auto-denied & recorded
  const badPermRun = await chat.send({ message: 'TRIGGER_PERM_UNSUPPORTED', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const badPermDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === badPermRun.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.equal(badPermDone.messages.find(m => m.role === 'assistant')?.text, 'UNSUPPORTED_PERM:reject-once')
  assert.ok(agy.stats().deniedPermissions.some(entry => entry.reason === 'unsupported_tool_kind'))

  // 5. Unsupported client method (fs/read_text_file) -> -32601 error response
  const fsRun = await chat.send({ message: 'TRIGGER_UNSUPPORTED_FS', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const fsDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === fsRun.runId)
    return r?.status === 'completed' ? r : null
  })
  assert.equal(fsDone.messages.find(m => m.role === 'assistant')?.text, 'FS_ERR:-32601')

  // 6. Quota error -> visible failed state in chat with kind='quota'
  const quotaRun = await chat.send({ message: 'TRIGGER_QUOTA_ERROR', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const quotaDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === quotaRun.runId)
    return r?.status === 'failed' ? r : null
  })
  assert.equal(quotaDone.error.kind, 'quota')
  assert.equal(quotaDone.error.origin, 'antigravity')

  // 7. Process crash mid-turn -> visible failed state in chat
  const crashRun = await chat.send({ message: 'TRIGGER_CRASH', conversationId: cancelRun.conversationId, engineId: 'antigravity' })
  const crashDone = await waitFor(() => {
    const r = chat.snapshot(cancelRun.conversationId).runs.find(x => x.runId === crashRun.runId)
    return r?.status === 'failed' ? r : null
  })
  assert.equal(crashDone.error.kind, 'network')
  assert.equal(crashDone.error.origin, 'antigravity')
  assert.match(crashDone.error.message, /프로세스가 종료/)

  // 8. Auth error -> visible failed state with kind='auth' and engine transitions to loginRequired
  const authThread = await agy.startThread({ cwd: dir })
  const authNotifs = []
  const unsub = agy.subscribe({ notification: (_id, msg) => authNotifs.push(msg) })
  await agy.startTurn({ threadId: authThread.thread.id, input: [{ type: 'text', text: 'TRIGGER_AUTH_ERROR' }] })
  const authFailed = await waitFor(() => authNotifs.find(n => n.method === 'turn/completed'))
  unsub()
  assert.equal(authFailed.params.turn.status, 'failed')
  assert.equal(authFailed.params.turn.error.kind, 'auth')
  assert.equal(agy.describe().status, 'loginRequired')
})

test('stub ACP: session/load resume (suppressing replay), config_option model fallback, and no-load failure', async t => {
  const dir = makeTempDir('agy-stub-load-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  // A. session/load after releaseThread + replay suppression + config_option fallback
  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createStubAcpSpawn(), extraEnv: { STUB_ACP_MODE: 'config-fallback' } },
  })
  t.after(() => agy.dispose())

  const started = await agy.startThread({ cwd: dir })
  await agy.releaseThread(started.thread.id)
  assert.equal(agy.stats().residentProcesses, 0)

  const notifs = []
  agy.subscribe({ notification: (_id, msg) => notifs.push(msg) })
  const resumed = await agy.resumeThread({ threadId: started.thread.id, cwd: dir, model: 'gemini-4-carbon-medium' })
  assert.equal(resumed.thread.id, started.thread.id)
  assert.equal(resumed.model, 'gemini-4-carbon-medium')
  assert.equal(JSON.stringify(notifs).includes('REPLAY_SHOULD_NOT_EMIT'), false, 'historical replay suppressed during session/load')

  // B. Server without loadSession support -> honest THREAD_RESUME_UNAVAILABLE error
  const noLoad = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: dir,
    resolveExecutable: () => NODE_BIN,
    clientOptions: { spawnImpl: createStubAcpSpawn(), extraEnv: { STUB_ACP_MODE: 'no-load' } },
  })
  t.after(() => noLoad.dispose())
  await assert.rejects(
    () => noLoad.resumeThread({ threadId: 'old-session-1', cwd: dir }),
    { code: 'THREAD_RESUME_UNAVAILABLE' },
  )

  // C. antigravityRpcThreadId parser
  assert.equal(antigravityRpcThreadId('antigravity:agy-sess-1:perm:42'), 'agy-sess-1')
  assert.equal(antigravityRpcThreadId('claude:abc:perm:1'), null)
})

test('bridge wiring: disabled when flag is off, registers and serves routes when EGDESK_ENGINE_ANTIGRAVITY=on', async () => {
  const offRegistry = new EngineRegistry({ defaultEngineId: 'codex' })
  const off = createAntigravityBridgeWiring({ env: {}, engineRegistry: offRegistry, publicEngines: () => offRegistry.publicEngines(), sendJson: () => {} })
  assert.equal(off, null)
  assert.equal(offRegistry.has('antigravity'), false)

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  try {
    const onRegistry = new EngineRegistry({ defaultEngineId: 'codex' })
    const sent = []
    const wiring = createAntigravityBridgeWiring({
      env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
      engineRegistry: onRegistry,
      publicEngines: () => onRegistry.publicEngines(),
      sendJson: (_res, code, body) => sent.push({ code, body }),
      probe: async () => readySnapshot(),
    })
    assert.ok(wiring)
    assert.equal(onRegistry.has('antigravity'), true)

    assert.equal(await wiring.handleHttp({ method: 'POST' }, {}, '/engines/antigravity/refresh'), true)
    assert.equal(sent.at(-1).code, 200)
    assert.equal(sent.at(-1).body.engine.id, 'antigravity')
    assert.equal(sent.at(-1).body.engine.status, 'ready')

    assert.equal(await wiring.handleHttp({ method: 'GET' }, {}, '/engines/antigravity/login-command'), true)
    assert.equal(sent.at(-1).body.line, 'agy acp --login')

    assert.equal(await wiring.handleHttp({ method: 'GET' }, {}, '/engines/other'), false)
    await wiring.dispose()
  } finally {
    if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY
    else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag
  }
})
