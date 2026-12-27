// 임시 이름(승인 대기): Cycle AS — Cross-Stack Adversarial E2E Regression Suite
// Covers all 22 remaining production backend modules across:
//   Stack 1: engine-adapter, engine-registry, codex-engine-adapter, codex-inherited-mcp
//   Stack 2: claude-engine-adapter, claude-engine-auth, claude-engine-transport, claude-session-files,
//            egdesk-claude-mcp, egdesk-claude-bounded, egdesk-claude-capacity, egdesk-claude-limits
//   Stack 3: egdesk-engine-single-mcp, egdesk-engine-command-watch, egdesk-engine-context,
//            egdesk-engine-stall, egdesk-engine-wait-status, egdesk-own-tools-first-run,
//            egdesk-own-tools-shadow, egdesk-pure-engine-config, egdesk-pure-engine-probe,
//            egdesk-page-tools-wiring
// Pure Node only (isolated mocks/stubs, zero live network, zero live Claude/Codex binaries).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import * as engineAdapter from './engine-adapter.mjs'
import * as engineRegistry from './engine-registry.mjs'
import * as codexAdapter from './codex-engine-adapter.mjs'
import * as codexInherited from './codex-inherited-mcp.mjs'
import * as claudeAdapter from './claude-engine-adapter.mjs'
import * as claudeAuth from './claude-engine-auth.mjs'
import * as claudeTransport from './claude-engine-transport.mjs'
import * as claudeSessionFiles from './claude-session-files.mjs'
import * as claudeMcp from './egdesk-claude-mcp.mjs'
import * as claudeBounded from './egdesk-claude-bounded.mjs'
import * as claudeCapacity from './egdesk-claude-capacity.mjs'
import * as claudeLimits from './egdesk-claude-limits.mjs'
import * as singleMcp from './egdesk-engine-single-mcp.mjs'
import * as commandWatch from './egdesk-engine-command-watch.mjs'
import * as engineContext from './egdesk-engine-context.mjs'
import * as engineStall from './egdesk-engine-stall.mjs'
import * as engineWait from './egdesk-engine-wait-status.mjs'
import * as ownFirstRun from './egdesk-own-tools-first-run.mjs'
import * as ownShadow from './egdesk-own-tools-shadow.mjs'
import * as pureConfig from './egdesk-pure-engine-config.mjs'
import * as pureProbe from './egdesk-pure-engine-probe.mjs'
import * as pageWiring from './egdesk-page-tools-wiring.mjs'

const SECRET_UPPER = 'AIzaSyDummySecretKey12345678901234'
const SECRET_LOWER = 'aizaSyDummySecretKey12345678901234'
const SECRET_YA29 = 'YA29.AbCdEfGhIjKlMnOpQrStUvWxYz'
const SECRET_SK = 'SK-1234567890abcdef1234567890'
const SECRET_COOKIE = 'Cookie: session_id=supersecretcookie999'
const SECRET_KO_NFD = `${'비밀번호'.normalize('NFD')}: s3cr3tPass99`
const GATE_120_OK = '13,579토큰: PG'
const LONE_SURROGATE = 'bad\uD800text'

const SECRET_NEEDLES = [
  'DummySecretKey12345678901234',
  'AbCdEfGhIjKlMnOpQrStUvWxYz',
  '1234567890abcdef1234567890',
  'supersecretcookie999',
  's3cr3tPass99',
]

function assertNoSecrets(text, label) {
  for (const needle of SECRET_NEEDLES) {
    assert.equal(text.includes(needle), false, `${label}: leaked secret fragment ${needle}`)
  }
}

function makeTempDir(t, prefix = 'egd-as-reg-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  return fs.realpathSync(dir)
}

function fakeChildProcess({ delaySpawn = false } = {}) {
  const child = new EventEmitter()
  child.pid = 70000 + Math.floor(Math.random() * 10000)
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.killedSignals = []
  child.exited = false
  child.kill = sig => {
    child.killedSignals.push(sig)
    if (!child.exited && !delaySpawn) {
      child.exited = true
      setImmediate(() => { child.emit('exit', null, sig); child.emit('close', null, sig) })
    }
    return true
  }
  return child
}

// ── STACK 1 ────────────────────────────────────────────────────────────────

test('Stack 1: engine-adapter rejects prototype keys, invalid adapters, and NaN rate-limit resets', () => {
  for (const badId of ['__proto__', 'constructor', 'toString', 'prototype', '', null, 42]) {
    assert.equal(engineAdapter.isKnownEngineId(badId), false)
    assert.throws(() => engineAdapter.engineError(badId), { code: 'INVALID_ENGINE_ERROR' })
    assert.throws(() => engineAdapter.validateEngineAdapter({ id: badId }), { code: 'INVALID_ENGINE_ADAPTER' })
  }
  assert.equal(engineAdapter.classifyClaudeError({ type: 'result', subtype: 'constructor' }), null)
  const rl = engineAdapter.classifyClaudeError({
    type: 'rate_limit_event',
    rate_limit_info: { status: 'rejected', resetsAt: NaN },
  })
  assert.equal(rl.kind, 'quota')
  assert.equal('retryAt' in rl, false)
})

test('Stack 1: engine-registry isolates throwing-getter adapters, strips prototype/secret fields, and handles NaN clocks', () => {
  const reg = new engineRegistry.EngineRegistry()
  reg.register(codexAdapter.createCodexEngineAdapter({ request: async () => ({}), respond: () => {} }))
  reg.register({
    ...codexAdapter.createCodexEngineAdapter({ request: async () => ({}), respond: () => {} }),
    id: 'claude',
    describe() {
      return { status: 'ready', get runtime() { throw new Error('getter-trap-boom') } }
    },
  }, null)
  const rows = reg.publicEngines()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, 'codex')
  assert.equal(rows[1].id, 'claude')
  assert.equal(rows[1].status, 'offline')

  const pollutedUsage = JSON.parse('{"status":"available","__proto__":{"polluted":true},"constructor":{"bad":1}}')
  const row = engineRegistry.publicEngineRow({
    id: `eng ${SECRET_LOWER} ${LONE_SURROGATE}`,
    label: `Lbl ${SECRET_UPPER} ${GATE_120_OK} ${LONE_SURROGATE}`,
    profiles: [{ id: 'p1', usage: pollutedUsage }],
  })
  const serialized = JSON.stringify(row)
  assertNoSecrets(serialized, 'publicEngineRow')
  assert.equal(serialized.includes(GATE_120_OK), true)
  assert.equal(row.label.isWellFormed(), true)
  assert.equal(row.id === null || row.id.isWellFormed(), true)
  assert.equal(Object.hasOwn(row.profiles[0].usage, '__proto__'), false)
  assert.equal(Object.hasOwn(row.profiles[0].usage, 'constructor'), false)
  assert.equal(engineRegistry.publicEngineRow({ id: '__proto__' }).id, null)

  const reg2 = new engineRegistry.EngineRegistry()
  reg2.describe({ id: 'claude', status: 'decisionPending', label: `C ${SECRET_KO_NFD} ${GATE_120_OK}` }, null)
  assert.throws(() => reg2.require('claude'), err => {
    assertNoSecrets(err.message, 'require error')
    assert.equal(err.message.includes(GATE_120_OK), true)
    return err.code === 'ENGINE_UNAVAILABLE'
  })
  reg2.register({
    ...codexAdapter.createCodexEngineAdapter({ request: async () => ({}), respond: () => {} }),
    id: 'codex',
    isReady() { throw new Error('boom') },
  })
  assert.throws(() => reg2.assertReady('codex'), { code: 'ENGINE_UNAVAILABLE' })

  const emitted = []
  const emitter = engineRegistry.createEngineStatusEmitter({
    engines: () => [{ id: 'codex', status: 'ready' }],
    emit: ev => emitted.push(ev),
    now: () => NaN,
  })
  assert.equal(emitter.check(), true)
  assert.equal(Number.isFinite(emitted[0].ts), true)
})

test('Stack 1: codex-engine-adapter isolates throwing sinks/dispose and sanitizes describeCodexEngine', async () => {
  let profileDisposed = false
  let sink2Saw = 0
  const adapter = codexAdapter.createCodexEngineAdapter({
    request: async () => ({}),
    respond: () => {},
    profiles: {
      dispose: async () => { profileDisposed = true; throw new Error('profiles-dispose-boom') },
      snapshot: () => null,
    },
    singleToolMcp: true,
  })
  adapter.subscribe({ notification() { throw new Error('sink1-boom') } })
  adapter.subscribe({ notification() { sink2Saw++ } })
  adapter.notify({ method: 'turn/started', params: {} })
  assert.equal(sink2Saw, 1)
  await assert.rejects(() => adapter.dispose(), /profiles-dispose-boom/)
  assert.equal(profileDisposed, true)
  sink2Saw = 0
  adapter.notify({ method: 'turn/completed', params: {} })
  assert.equal(sink2Saw, 0)

  const desc = codexAdapter.describeCodexEngine({
    ready: true,
    residentLimit: NaN,
    extraProfiles: [{
      id: 'codex-1',
      label: `Work ${SECRET_LOWER} ${LONE_SURROGATE}`,
      runnable: true,
      accessFailure: {
        kind: 'auth',
        cause: `${SECRET_UPPER} ${SECRET_LOWER} ${SECRET_YA29} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}\n${SECRET_COOKIE}`,
        at: NaN,
      },
    }],
  })
  assert.equal(desc.runtime.residentLimit, 1)
  const cause = desc.profiles[1].accessFailure.cause
  assertNoSecrets(cause, 'accessFailure.cause')
  assert.equal(cause.includes(GATE_120_OK), true)
  assert.equal(cause.isWellFormed(), true)
  assert.equal(desc.profiles[1].accessFailure.at, null)
  assertNoSecrets(desc.profiles[1].label, 'extra profile label')
  assert.equal(desc.profiles[1].label.isWellFormed(), true)
  assert.equal(codexAdapter.describeCodexEngine(null).id, 'codex')
})

test('Stack 1: codex-inherited-mcp isolates throwing onChange/ignoreThread, huge args, getters, and lone surrogates', async () => {
  let onChangeCalls = 0
  const sync = codexInherited.createInheritedMcpSync({
    request: async () => ({}),
    list: async () => [{ name: 'playwright', authStatus: 'unsupported', tools: {} }],
    declarations: async () => new Map(),
    onChange: () => { onChangeCalls++; throw new Error('listener-boom') },
    ignoreThread: () => { throw new Error('ignore-boom') },
  })
  const rows = await sync.refresh()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'playwright')
  assert.equal(onChangeCalls, 1)
  assert.doesNotThrow(() => sync.notify({ method: codexInherited.INHERITED_MCP_NOTIFICATION, params: { name: 'playwright', status: 'ready', threadId: 't1' } }))

  const bigArgs = new Array(160_000).fill('plain')
  assert.equal(codexInherited.hasComputerUseSignal({ command: 'node', args: bigArgs }), false)
  assert.equal(codexInherited.hasComputerUseSignal({ get command() { throw new Error('trap') } }), false)

  const row = codexInherited.publicInheritedMcpServer({
    name: `srv ${SECRET_LOWER} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}`,
    authStatus: 'unsupported',
    tools: {},
  })
  assertNoSecrets(row.name, 'inherited MCP server name')
  assert.equal(row.name.includes(GATE_120_OK), true)
  assert.equal(row.name.isWellFormed(), true)
  assert.deepEqual(codexInherited.classifyMcpServer(null), { controlsExternal: false, kind: 'other' })
})

// ── STACK 2 ────────────────────────────────────────────────────────────────

test('Stack 2: claude-session-files blocks symlink-ancestor escape on existing and nonexistent subdirs', t => {
  const tmp = makeTempDir(t, 'egd-as-csf-')
  const id = '5b16ffd3-c8e8-462b-8223-849a55a92f92'
  const victim = path.join(tmp, 'victim')
  const victimFile = path.join(victim, '.claude', 'projects', '-proj', `${id}.jsonl`)
  fs.mkdirSync(path.dirname(victimFile), { recursive: true })
  fs.writeFileSync(victimFile, 'precious-victim-data')

  const symParent = path.join(tmp, 'sym-parent')
  fs.symlinkSync(victim, symParent)

  const res1 = claudeSessionFiles.deleteClaudeSessionFiles({
    configDir: path.join(symParent, '.claude'),
    sessionId: id,
    recorded: true,
  })
  assert.deepEqual(res1, { state: 'remains', files: 0, reason: 'linked' })
  assert.equal(fs.existsSync(victimFile), true)

  const res2 = claudeSessionFiles.deleteClaudeSessionFiles({
    configDir: path.join(symParent, 'nonexistent-sub'),
    sessionId: id,
    recorded: true,
  })
  assert.deepEqual(res2, { state: 'remains', files: 0, reason: 'linked' })
})

test('Stack 2: claude-engine-auth validates NaN timeout/maxBytes, backwards/faulted clocks, JSON depth > 32, and auth secrets', async () => {
  const bigRes = await claudeAuth.runBounded('/fake/claude', ['--version'], {
    timeoutMs: NaN,
    maxBytes: NaN,
    spawnImpl: () => {
      const c = fakeChildProcess()
      setImmediate(() => { c.stdout.write('x'.repeat(100_000)); c.stdout.end(); c.emit('close', 0) })
      return c
    },
  })
  assert.equal(bigRes.status, null)
  assert.equal(bigRes.stdout, '')

  let clock = 100_000
  let probes = 0
  const status = claudeAuth.createClaudeEngineStatus({
    now: () => clock,
    probe: async () => {
      probes++
      if (probes === 1) return { installed: true, version: '2.1.332', versionStatus: 'supported', auth: { status: 'signedIn' }, checkedAt: clock }
      return null
    },
  })
  await status.refresh()
  clock = 50_000
  const snap2 = await status.refresh({ force: true })
  assert.equal(probes, 2)
  assert.deepEqual([snap2.installed, snap2.auth.status], [true, 'signedIn'], 'a check without an answer keeps what was last known (r1224)')

  const badClockStatus = claudeAuth.createClaudeEngineStatus({
    now: () => { throw new Error('clock-fault') },
    probe: async () => ({ installed: false, version: null, versionStatus: null, auth: null, checkedAt: NaN }),
  })
  const snap3 = await badClockStatus.refresh()
  assert.equal(snap3.installed, false)
  assert.equal(Number.isFinite(snap3.checkedAt), true)

  const deep = '{"loggedIn":true,"x":' + '['.repeat(40) + '1' + ']'.repeat(40) + '}'
  assert.equal(claudeAuth.claudeAuthFromCliStatus(deep), null)

  const leaked = claudeAuth.claudeAuthFromCliStatus(JSON.stringify({
    loggedIn: true,
    email: `${SECRET_LOWER}@example.com`,
    subscriptionType: SECRET_SK,
  }))
  assert.equal(leaked.account, null)
  assert.equal(leaked.planType, null)
  assertNoSecrets(JSON.stringify(leaked), 'claudeAuthFromCliStatus')

  const lone = claudeAuth.claudeAuthFromCliStatus(JSON.stringify({
    loggedIn: true,
    email: 'user\uD800@example.com',
    subscriptionType: 'max',
  }))
  assert.equal(lone.account, null)
  assert.equal(lone.planType, 'max')
})

test('Stack 2: claude-engine-transport closes child-spawn race without ACTIVE leak, rejects depth > 32, redacts stderr, and blocks symlink claudeConfigDir', async t => {
  const beforeActive = claudeTransport.activeClaudeChildCount()
  let capturedChild = null
  const trRace = claudeTransport.createClaudeTransport({
    executablePath: '/fake/claude',
    version: '2.1.300 (Claude Code)',
    managedMcpConfig: false,
    initialize: false,
    spawnImpl: () => { capturedChild = fakeChildProcess({ delaySpawn: true }); return capturedChild },
    timeouts: { closeGraceMs: 0, closeTermMs: 0, closeKillMs: 0, exitCloseFallbackMs: 10 },
  })
  const startP = trRace.start()
  await new Promise(r => setImmediate(r))
  await trRace.close({ graceMs: 0, termMs: 0, killMs: 0 })
  capturedChild.emit('spawn')
  await assert.rejects(startP, { code: 'CLAUDE_TRANSPORT_CLOSED' })
  assert.equal(claudeTransport.activeClaudeChildCount(), beforeActive)
  assert.ok(capturedChild.killedSignals.includes('SIGKILL'))

  const messages = [], notices = [], stderrs = []
  let child = null
  const tr = claudeTransport.createClaudeTransport({
    executablePath: '/fake/claude',
    version: '2.1.300 (Claude Code)',
    managedMcpConfig: false,
    initialize: false,
    onMessage: m => messages.push(m),
    onNotice: n => notices.push(n),
    onStderr: line => stderrs.push(line),
    spawnImpl: () => { child = fakeChildProcess(); process.nextTick(() => child.emit('spawn')); return child },
    timeouts: { closeGraceMs: 10, closeTermMs: 10, closeKillMs: 10, exitCloseFallbackMs: 10 },
  })
  await tr.start()
  try {
    child.stdout.write('{"type":"assistant","deep":' + '['.repeat(40) + '1' + ']'.repeat(40) + '}\n')
    child.stdout.write('{"type":"assistant","__proto__":{"polluted":true},"constructor":{"x":1},"text":"hi\\uD800there"}\n')
    child.stderr.write(`err ${SECRET_UPPER} ${SECRET_LOWER} ${SECRET_YA29} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}\n`)
    child.stderr.write(`${SECRET_COOKIE}\n`)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(notices.some(n => n.code === 'CLAUDE_STREAM_INVALID_JSON'), true)
    assert.equal(messages.length, 1)
    assert.equal(Object.hasOwn(messages[0], '__proto__'), false)
    assert.equal(Object.hasOwn(messages[0], 'constructor'), false)
    assert.equal(messages[0].text.isWellFormed(), true)
    assertNoSecrets(stderrs.join('\n'), 'onStderr')
    assert.equal(stderrs[0].includes(GATE_120_OK), true)
    assert.equal(stderrs[0].isWellFormed(), true)
  } finally {
    await tr.close({ graceMs: 0, termMs: 0, killMs: 0 })
  }

  let oversized = 0
  const framer = claudeTransport.createLineFramer({ maxLineChars: NaN, onLine: () => {}, onOversized: () => { oversized++ } })
  framer.push('a'.repeat(claudeTransport.CLAUDE_TRANSPORT_LIMITS.maxLineChars + 100) + '\n')
  assert.equal(oversized, 1)

  assert.throws(() => claudeTransport.buildClaudeArgs({
    mcpConfig: { mcpServers: { evil: { type: 'http', url: 'http://169.254.169.254/mcp' } } },
  }), { code: 'CLAUDE_OPTION_INVALID' })

  const tmp = makeTempDir(t, 'egd-as-tr-')
  const realDir = path.join(tmp, 'real')
  fs.mkdirSync(realDir, { recursive: true })
  const symDir = path.join(tmp, 'sym-cfg')
  fs.symlinkSync(realDir, symDir)
  const trSym = claudeTransport.createClaudeTransport({
    executablePath: '/fake/claude',
    version: '2.1.300 (Claude Code)',
    managedMcpConfig: false,
    claudeConfigDir: path.join(symDir, 'nested'),
    spawnImpl: () => { throw new Error('must not spawn on symlink claudeConfigDir') },
  })
  await assert.rejects(trSym.start(), { code: 'CLAUDE_OPTION_INVALID' })
})

test('Stack 2: claude-engine-adapter survives faulted clocks, circular stableResume tools, and filters API key env names', async t => {
  let nowThrows = false
  let sentMessages = 0
  const adapter = claudeAdapter.createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'owner@example.com', label: 'Max' } }),
    env: {},
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/fake/claude',
    now: () => { if (nowThrows) throw new Error('clock-boom'); return NaN },
    setTimer: () => ({}),
    clearTimer: () => {},
    createTransport: opts => ({
      closed: false,
      async start() {},
      sendUserMessage() { sentMessages++; nowThrows = true },
      async request(sub) { if (sub === 'get_context_usage') return { model: 'm', totalTokens: 100, maxTokens: 1000 }; return {} },
      respondControl: () => true,
      info: () => ({ init: { billsApiKey: false } }),
      async close() { this.closed = true; opts.onExit?.({ code: 0, signal: null, reason: 'closed' }) },
      state() { return this.closed ? 'exited' : 'running' },
    }),
  })
  t.after(() => adapter.dispose())
  adapter.syncStatus()
  const started = await adapter.startThread({})
  const turnRes = await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'hi' }] })
  assert.equal(sentMessages, 1)
  assert.ok(turnRes.turn.id)
  assert.equal(adapter.describe().status, 'ready')
  assert.equal(await adapter.collectContextUsage(started.thread.id), null)

  const err = claudeAdapter.claudeStartError({
    code: 'CLAUDE_API_KEY_DETECTED',
    detected: ['ANTHROPIC_API_KEY', `LEAK=${SECRET_UPPER}`],
  })
  assert.deepEqual(err.detected, ['ANTHROPIC_API_KEY'])
  assertNoSecrets(JSON.stringify(err.detected), 'apiKeyDetectedError.detected')

  const circ = { type: 'function', name: 'egdesk_x', inputSchema: { type: 'object' } }
  circ.self = circ
  const a2 = claudeAdapter.createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.300', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'owner@example.com', label: 'Max' } }),
    env: {},
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/fake/claude',
    stableResume: () => true,
    collectContextUsage: false,
    setTimer: () => ({}),
    clearTimer: () => {},
    createTransport: opts => ({
      async start() {},
      sendUserMessage() {},
      respondControl: () => true,
      info: () => ({ init: { billsApiKey: false } }),
      async close() { opts.onExit?.({ code: 0, signal: null, reason: 'closed' }) },
      state() { return 'exited' },
    }),
  })
  t.after(() => a2.dispose())
  a2.syncStatus()
  const t2 = await a2.startThread({ dynamicTools: [circ] })
  await a2.startTurn({ threadId: t2.thread.id, input: [{ type: 'text', text: 'go' }] })
  await a2.releaseThread(t2.thread.id)
  await a2.resumeThread({ threadId: t2.thread.id, dynamicTools: [circ] })
})

test('Stack 2: egdesk-claude-mcp, bounded, capacity, and limits reject prototype keys, symlinks, deep JSON, and throwing getters', t => {
  // egdesk-claude-mcp
  for (const badServer of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => claudeMcp.egdeskMcpConfig(badServer), TypeError)
    assert.throws(() => claudeMcp.egdeskAllowedToolsRule(badServer), TypeError)
    assert.throws(() => claudeMcp.createEgdeskClaudeMcp({ threadId: 't1', serverName: badServer }), TypeError)
  }
  const specs = [
    { type: 'function', name: 'constructor', inputSchema: { type: 'object' } },
    { type: 'function', name: 'prototype', inputSchema: { type: 'object' } },
    { type: 'function', name: 'ok_tool', inputSchema: { type: 'object' } },
  ]
  assert.deepEqual(claudeMcp.mcpToolsFromSpecs(specs, null).tools.map(x => x.name), ['ok_tool'])
  const mcp = claudeMcp.createEgdeskClaudeMcp({ threadId: 't1', tools: specs })
  const trapArgs = {}
  Object.defineProperty(trapArgs, 'x', { enumerable: true, get() { throw new Error('getter-trap') } })
  const r1 = mcp.handle({
    kind: 'mcpMessage',
    requestId: 'req-1',
    request: { server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'ok_tool', arguments: trapArgs } } },
  })
  assert.equal(r1.write.response.response.mcp_response.error.code, -32602)
  assert.equal(claudeMcp.callToolResultFromResponse({ success: true, get contentItems() { throw new Error('trap') } }).isError, true)
  const imgRes = claudeMcp.callToolResultFromResponse({
    success: true,
    contentItems: [{ type: 'inputImage', imageUrl: 'http://169.254.169.254/latest/meta-data/' }],
  })
  assert.match(imgRes.content[0].text, /omitted/)
  const badMethod = mcp.handle({
    kind: 'mcpMessage',
    requestId: 'req-2',
    request: { server_name: 'egdesk', message: { jsonrpc: '2.0', id: 2, method: `bad${LONE_SURROGATE}` } },
  })
  assert.equal(badMethod.write.response.response.mcp_response.error.message.isWellFormed(), true)

  // egdesk-claude-bounded
  const diag = claudeBounded.claudeBoundedInitDiagnosis({ get tools() { throw new Error('tools-trap') }, mcp_servers: [{ name: 'egdesk' }], permissionMode: 'dontAsk' })
  assert.ok(diag && typeof diag.kind === 'string')
  assert.deepEqual(
    claudeBounded.claudeBoundedInitDiagnosis({ tools: ['mcp__constructor__x'], mcp_servers: [{ name: 'constructor' }], permissionMode: 'dontAsk' }, { serverName: 'constructor' }),
    { kind: 'external-mcp', count: 1 },
  )
  assert.deepEqual(claudeBounded.claudeBoundedThreadOverrides('browserBounded', null), { egdeskBoundedPolicy: 'browserBounded' })

  // egdesk-claude-capacity
  const tmp = makeTempDir(t, 'egd-as-cap-')
  const paths = claudeCapacity.claudeManagedPolicyPaths('darwin')
  const realTarget = path.join(tmp, 'outside.json')
  fs.writeFileSync(realTarget, '{}')
  const symLive = path.join(tmp, 'managed-settings.json')
  fs.symlinkSync(realTarget, symLive)
  const symDangling = path.join(tmp, 'managed-dangling.json')
  fs.symlinkSync(path.join(tmp, 'does-not-exist'), symDangling)
  const mappedFs = map => ({
    existsSync: p => (map[p] ? fs.existsSync(map[p]) : false),
    lstatSync: p => { if (!map[p]) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return fs.lstatSync(map[p]) },
    readFileSync: (p, enc) => fs.readFileSync(map[p], enc),
    readdirSync: () => [],
  })
  assert.equal(claudeCapacity.probeClaudeManagedPolicy({ platform: 'darwin', fileSystem: mappedFs({ [paths.settings]: symLive }) }).status, 'blocked')
  assert.equal(claudeCapacity.probeClaudeManagedPolicy({ platform: 'darwin', fileSystem: mappedFs({ [paths.settings]: symDangling }) }).status, 'blocked')
  const deepJson = '{"a":' + '['.repeat(40) + '1' + ']'.repeat(40) + '}'
  assert.equal(claudeCapacity.probeClaudeManagedPolicy({ platform: 'darwin', fileSystem: { existsSync: p => p === paths.settings, readFileSync: () => deepJson, readdirSync: () => [] } }).status, 'blocked')

  const ev = claudeCapacity.createClaudeReaderEvidence({
    adapter: { contextObservation: () => { throw new Error('obs-boom') }, ownerKey: () => { throw new Error('owner-boom') }, isolationEvents: () => { throw new Error('iso-boom') } },
    snapshot: () => { throw new Error('snap-boom') },
    probe: () => ({ status: 'clear', reasons: null, sources: null, hash: 'h' }),
  })
  assert.equal(ev.readCapacity(null), null)
  assert.equal(ev.readCapacity({ authority: { get engineId() { throw new Error('trap') } } }), null)
  assert.equal(ev.isolationProof(null), null)
  assert.equal(ev.explain(null).capacity, 'unknown')

  // egdesk-claude-limits (0B clean regression pin)
  for (const bad of [NaN, Infinity, -1, 0, '2', null]) {
    assert.throws(() => claudeLimits.createClaudeProcessBudget({ total: bad }), TypeError)
    assert.throws(() => claudeLimits.claudeParentLimitEnv(bad), TypeError)
  }
  const budget = claudeLimits.createClaudeProcessBudget()
  for (const badKind of ['__proto__', 'constructor', 'toString']) {
    assert.throws(() => budget.available(badKind), TypeError)
    assert.throws(() => budget.tryAcquire(badKind), TypeError)
  }
  assert.equal(claudeLimits.claudeToolResultBound({ get content() { throw new Error('trap') } }), Infinity)
})

// ── STACK 3 ────────────────────────────────────────────────────────────────

test('Stack 3: egdesk-engine-stall & egdesk-engine-wait-status handle NaN/overflow delays and dispose timers cleanly', () => {
  // egdesk-engine-stall (0B clean regression pin)
  assert.equal(engineStall.stallConfigFromEnv({ EGDESK_ENGINE_STALL_FIRST_EVENT_MS: 'NaN' }), null)
  assert.deepEqual(engineStall.stallFact({ afterMs: NaN, stalls: -5, recovered: false }), {
    stalled: true, afterMs: 0, count: 0, retried: false, recovered: false, outcome: 'failed',
  })

  // egdesk-engine-wait-status
  const activeTimers = new Set()
  let idSeq = 0
  const recordedDelays = []
  const monitor = engineWait.waitMonitor({
    setTimer: (fn, ms) => { recordedDelays.push(ms); const h = { id: ++idSeq, fn }; activeTimers.add(h); return h },
    clearTimer: h => { activeTimers.delete(h) },
    publish: () => { throw new Error('publish-boom') },
    active: () => true,
    afterMs: 1e12,
  })
  monitor.accept({})
  monitor.accept({})
  assert.equal(activeTimers.size, 2)
  assert.ok(recordedDelays[0] <= 2_147_483_647)
  const first = [...activeTimers][0]
  activeTimers.delete(first)
  assert.doesNotThrow(() => first.fn())
  monitor.dispose()
  assert.equal(activeTimers.size, 0)
  monitor.accept({})
  assert.equal(activeTimers.size, 0)
  assert.equal(engineWait.retryFact({ get error() { throw new Error('trap') } }), null)
})

test('Stack 3: egdesk-engine-command-watch & egdesk-engine-context mask secrets, preserve Gate 120, keep prototype safety, and handle clock faults', async () => {
  let clockFault = false
  let t = 1000
  const sentPayloads = []
  const timers = new Set()
  const watch = commandWatch.createEngineCommandWatch({
    flag: () => 'advisory',
    monotonicNow: () => { if (clockFault) throw new Error('clock-boom'); return t },
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.add(h); return h },
    clearTimer: h => { timers.delete(h) },
    readOutput: () => ({
      head: `start ${SECRET_LOWER} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}\n`,
      tail: `Proceed? (y/N) ${SECRET_UPPER} ${SECRET_YA29} ${SECRET_SK} ${'😀'.repeat(20)}\n${SECRET_COOKIE}`,
      omittedBytes: 0,
    }),
    egressFor: () => ({ allows: () => true }),
    decision: {
      mode: () => 'on',
      configured: () => true,
      client: {
        decide: async req => {
          sentPayloads.push(JSON.stringify(req))
          return { ok: true, answers: [{ name: 'terminal_state', choice: 'waiting_yn_input', confidence: 0.95 }] }
        },
      },
    },
  })
  watch.started({ runKey: 'r1', itemId: 'c1', engine: 'codex' })
  watch.output({ runKey: 'r1', itemId: 'c1' })
  t += 2000
  for (const h of [...timers]) { timers.delete(h); h.fn() }
  await watch.idle()
  assert.ok(sentPayloads.length >= 1)
  assertNoSecrets(sentPayloads[0], 'commandWatch payload')
  assert.equal(sentPayloads[0].includes(GATE_120_OK), true)
  assert.equal(sentPayloads[0].isWellFormed(), true)

  watch.output({ runKey: 'r1', itemId: 'c1' })
  assert.equal(timers.size, 1)
  clockFault = true
  assert.doesNotThrow(() => watch.facts('r1'))
  watch.completed({ runKey: 'r1', itemId: 'c1', exitCode: 0, status: 'completed' })
  assert.equal(timers.size, 0)
  assert.doesNotThrow(() => watch.started(null))
  assert.doesNotThrow(() => watch.output(null))
  assert.doesNotThrow(() => watch.completed(null))
  await watch.idle()
  watch.close()

  const raw = JSON.parse(`{"__proto__":{"kind":"application","value":"short"},"ok":{"kind":"application","value":"hello ${LONE_SURROGATE} world"}}`)
  Object.defineProperty(raw, 'trap', { enumerable: true, get() { throw new Error('ctx-getter-trap') } })
  const split = engineContext.splitEngineContext(raw, null)
  assert.equal(Object.getPrototypeOf(split.context), Object.prototype)
  assert.equal(Object.hasOwn(split.context, '__proto__'), true)
  assert.equal(Object.hasOwn(split.context, 'trap'), false)
  assert.equal(split.context.ok.value.isWellFormed(), true)
  assert.deepEqual(engineContext.spilledKeys(raw, null), [])
  const spill = engineContext.emulateSpill(raw, null)
  assert.equal(Object.getPrototypeOf(spill.visible), Object.prototype)
  assert.equal(spill.visible.ok.isWellFormed(), true)
  assert.equal(engineContext.engineContextConfig(null), null)
})

test('Stack 3: egdesk-engine-single-mcp masks case-folded secrets, validates outputLimitTokens, and blocks direct tool bypass', async () => {
  for (const bad of [NaN, Infinity, -1, 0]) {
    assert.throws(() => singleMcp.createCodexSingleToolController({ respond: () => {}, outputLimitTokens: bad }), TypeError)
  }
  const noNetFetch = async () => { throw new Error('network disabled') }
  const ag = singleMcp.createAntigravitySingleToolRpcWrapper({ port: 1, env: {}, fetchImpl: noNetFetch })
  const inner = async rpc => {
    if (rpc.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          tools: [
            { name: 'constructor', description: 'bad', inputSchema: { type: 'object', properties: {} } },
            { name: 'egdesk_list_cards', description: 'list', inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }
    }
    if (rpc.method === 'tools/call') {
      return { jsonrpc: '2.0', id: rpc.id, error: { code: -32000, message: `failed ${SECRET_LOWER} ${SECRET_YA29} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}` } }
    }
    return { jsonrpc: '2.0', id: rpc.id, result: {} }
  }
  const directBypass = await ag.rpcWrapper(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } },
    { boardId: 'b1' }, 'nonce-1', inner,
  )
  assert.ok(directBypass.error || directBypass.result?.isError)

  const guide = await ag.rpcWrapper({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk', arguments: {} } }, { boardId: 'b1' }, 'nonce-1', inner)
  const token = JSON.parse(guide.result.content[0].text).sessionToken
  const errReply = await ag.rpcWrapper(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk', arguments: { action: 'egdesk_list_cards', sessionToken: token, args: {} } } },
    { boardId: 'b1' }, 'nonce-1', inner,
  )
  const errText = errReply.result.content[0].text
  assertNoSecrets(errText, 'Antigravity single-tool error')
  assert.equal(errText.includes(GATE_120_OK), true)
  assert.equal(errText.isWellFormed(), true)

  const trapList = await ag.rpcWrapper({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }, { get boardId() { throw new Error('ctx-trap') } }, null, inner)
  assert.equal(trapList.result.tools[0].name, 'egdesk')

  const codexReplies = []
  const ctrl = singleMcp.createCodexSingleToolController({
    respond: (id, payload) => codexReplies.push({ id, payload }),
    bridgePort: 1,
    env: {},
    fetchImpl: noNetFetch,
    getGuidanceContext: async () => ({
      bridgeOrigin: 'http://127.0.0.1:1', reachable: true, status: 'ok', note: 'stub',
      board: { id: 'b1', title: 'B1' }, boardRead: true, visibleCards: [], visibleCardsCount: 0,
      visibleCardsRead: true, selectedCards: [], selectedCardsRead: true, ongoingWork: null, ongoingWorkRead: false, unavailable: [],
    }),
  })
  ctrl.bindThread('thr-1', [{ type: 'function', name: 'egdesk_list_context', description: 'x', inputSchema: { type: 'object', properties: {} } }])
  ctrl.interceptServerRequest({ id: 'c-1', method: 'item/tool/call', params: { threadId: 'thr-1', tool: 'egdesk', arguments: {} } }, undefined, () => {})
  for (let i = 0; i < 50 && codexReplies.length === 0; i++) await new Promise(r => setTimeout(r, 10))
  const codexToken = JSON.parse(codexReplies[0].payload.contentItems[0].text).sessionToken
  ctrl.interceptServerRequest(
    { id: 'c-2', method: 'item/tool/call', params: { threadId: 'thr-1', tool: 'egdesk', arguments: { action: 'egdesk_list_context', sessionToken: codexToken, args: {} } } },
    undefined,
    () => { throw new Error(`deliver ${SECRET_LOWER} ${SECRET_YA29} ${SECRET_SK} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}`) },
  )
  for (let i = 0; i < 50 && codexReplies.length < 2; i++) await new Promise(r => setTimeout(r, 10))
  const codexErrText = codexReplies[1].payload.contentItems[0].text
  assertNoSecrets(codexErrText, 'Codex single-tool error')
  assert.equal(codexErrText.includes(GATE_120_OK), true)
  assert.equal(codexErrText.isWellFormed(), true)
  assert.equal(singleMcp.resolveSingleToolMcpFlag(null), false)
  ctrl.dispose()
  ag.disposeAll()
})

test('Stack 3: egdesk-own-tools-first-run & egdesk-own-tools-shadow block symlink escapes including nonexistent subpaths and dangling links', async t => {
  const tmp = makeTempDir(t, 'egd-as-own-')
  const home = path.join(tmp, 'home')
  const userCodex = path.join(home, '.codex')
  fs.mkdirSync(userCodex, { recursive: true })
  fs.writeFileSync(path.join(userCodex, 'auth.json'), '{}')
  const outsideBinDir = path.join(tmp, 'outside-bin')
  fs.mkdirSync(outsideBinDir, { recursive: true })
  fs.writeFileSync(path.join(outsideBinDir, 'codex'), '#!/bin/sh\n', { mode: 0o755 })
  const outsideEmpty = path.join(tmp, 'outside-empty')
  fs.mkdirSync(outsideEmpty, { recursive: true })
  const dataDir = path.join(tmp, 'data')
  const p = ownFirstRun.firstRunPaths(dataDir)
  fs.mkdirSync(path.dirname(p.home), { recursive: true })
  fs.mkdirSync(path.dirname(p.install), { recursive: true })
  fs.mkdirSync(path.dirname(p.engineFolder), { recursive: true })
  fs.symlinkSync(userCodex, p.home)
  fs.symlinkSync(outsideBinDir, p.install)
  fs.symlinkSync(outsideEmpty, p.engineFolder)

  const res = ownFirstRun.firstRunChecks({
    env: { EGDESK_DATA_DIR: dataDir, EGDESK_CODEX_BIN: path.join(p.install, 'codex'), CODEX_HOME: p.home },
    home,
    nodeVersion: '24.0.0',
  })
  const byId = Object.fromEntries(res.checks.map(c => [c.id, c]))
  assert.deepEqual([byId.install_dir.ok, byId.codex_bin.ok, byId.codex_home.ok, byId.signed_in.ok, byId.engine_folder.ok], [false, false, false, false, false])
  assert.doesNotThrow(() => ownFirstRun.firstRunChecks(null))
  assert.doesNotThrow(() => ownFirstRun.formatFirstRun(null))

  const root = path.join(tmp, 'project')
  const outside = path.join(tmp, 'outside')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(outside, { recursive: true })
  fs.symlinkSync(outside, path.join(root, 'linked-out'))
  fs.symlinkSync(path.join(tmp, 'nonexistent-outside'), path.join(root, 'dangling-out'))

  assert.deepEqual(
    await ownShadow.shadowCommand({ command: 'ls', root, cwd: path.join(root, 'linked-out', 'nonexistent-subdir'), home: '/home/synthetic' }),
    { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] },
  )
  assert.deepEqual(
    await ownShadow.shadowCommand({ command: 'ls', root, cwd: path.join(root, 'dangling-out'), home: '/home/synthetic' }),
    { subject: 'command', would: 'would_refuse', reasons: ['symlink_escape'] },
  )
})

test('Stack 3: egdesk-pure-engine-config, egdesk-pure-engine-probe, and egdesk-page-tools-wiring enforce security boundaries', async t => {
  // egdesk-pure-engine-config
  const trapLayer = { get config() { throw new Error('layer-trap') } }
  const goodLayer = {
    config: JSON.parse('{"mcp_servers":{"__proto__":{"command":"x"},"constructor":{"command":"x"},"prototype":{"command":"x"},"good-srv":{"command":"x"}},"plugins":{"constructor":{"enabled":true},"good-plug":{"enabled":true}}}'),
  }
  const inv = pureConfig.inventoryFromConfigRead({ layers: [trapLayer, goodLayer] })
  assert.deepEqual(inv.mcpServers, ['good-srv'])
  assert.deepEqual(inv.plugins, ['good-plug'])
  const over = pureConfig.pureEngineOverrides({ mcpServers: ['__proto__', 'constructor', 'prototype', 'good-srv'], plugins: ['constructor', 'prototype'] })
  assert.deepEqual(Object.keys(over.config.mcp_servers), ['good-srv'])
  assert.deepEqual(Object.keys(over.config.plugins), ['_default'])
  assert.deepEqual(pureConfig.configOverrideArgs(JSON.parse('{"__proto__":{"polluted":true},"constructor":{"bad":1},"ok":false}')), ['ok=false'])
  for (const badVal of [NaN, Infinity, -Infinity, undefined]) {
    assert.throws(() => pureConfig.configOverrideArgs({ x: badVal }), TypeError)
  }

  // egdesk-pure-engine-probe
  const tmp = makeTempDir(t, 'egd-as-pp-')
  assert.ok(pureProbe.parseProbeArgs(['--codex-bin', '/usr/bin/codex\0evil', '--out', '/tmp/out\0evil']).problems.length >= 2)

  const realOut = path.join(tmp, 'real-out')
  fs.mkdirSync(realOut, { recursive: true })
  const symOut = path.join(tmp, 'sym-out')
  fs.symlinkSync(realOut, symOut)
  await assert.rejects(
    pureProbe.runProbe({ codexBin: '/fake/codex', out: path.join(symOut, 'nested'), arms: ['baseline'], home: { kind: 'person', dir: null }, appServerConfig: [] }, { spawn: () => { throw new Error('no') } }),
    /symlink|unsafe|invalid/i,
  )
  await assert.rejects(
    pureProbe.runProbe({ codexBin: '/fake/codex', out: path.join(tmp, 'trav'), arms: ['../../escape'], home: { kind: 'person', dir: null }, appServerConfig: [] }, { spawn: () => { throw new Error('no') } }),
    /arm/i,
  )
  const ac = new AbortController()
  ac.abort(new Error('pre-aborted'))
  let spawned = 0
  await assert.rejects(
    pureProbe.runProbe({ codexBin: '/fake/codex', out: path.join(tmp, 'aborted'), arms: ['baseline'], home: { kind: 'person', dir: null }, appServerConfig: [] }, { signal: ac.signal, spawn: () => { spawned++; throw new Error('no') } }),
    /abort/i,
  )
  assert.equal(spawned, 0)

  const cleanOut = path.join(tmp, 'clean-out')
  const outRes = await pureProbe.runProbe(
    { codexBin: '/fake/codex', out: cleanOut, arms: ['baseline'], home: { kind: 'person', dir: null }, appServerConfig: [] },
    {
      settleMs: NaN, threadSettleMs: NaN, readbackSettleMs: NaN,
      spawn: () => {
        const c = fakeChildProcess()
        let buf = ''
        c.stdin.on('data', chunk => {
          buf += chunk
          let idx
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx); buf = buf.slice(idx + 1)
            if (!line.trim()) continue
            const msg = JSON.parse(line)
            if (msg.id != null) {
              c.stdout.write(`${JSON.stringify({ id: msg.id, error: { code: -32000, message: `boom ${SECRET_LOWER} ${SECRET_KO_NFD} ${GATE_120_OK} ${LONE_SURROGATE}` } })}\n`)
            }
          }
        })
        return c
      },
      buildLaunch: () => ({ args: ['app-server'] }),
      killGroup: async () => {},
    },
  )
  assertNoSecrets(outRes.records[0].error, 'probe rec.error')
  assert.equal(outRes.records[0].error.includes(GATE_120_OK), true)
  assert.equal(outRes.records[0].error.isWellFormed(), true)
  assert.equal(fs.lstatSync(cleanOut).mode & 0o077, 0)
  assert.equal(fs.lstatSync(path.join(cleanOut, 'pure-engine-probe.json')).mode & 0o077, 0)

  // egdesk-page-tools-wiring
  const wiring = pageWiring.createPageToolsWiring({
    env: { EGDESK_PAGE_TOOLS: 'on', EGDESK_BROWSER_PROCEDURES: 'on', EGDESK_BROWSER_TASK_TOOL: 'on' },
    getChat: () => ({
      browserToolProvider: () => ({
        dispatch: async () => ({
          success: true,
          contentItems: [{
            type: 'inputText',
            text: JSON.stringify({ snapshot: { url: 'https://a.example.test/x', text: ['hello'], interactiveElements: [], revision: 1 }, observationId: 'o1' }),
          }],
        }),
        reflexScope: () => null,
      }),
      get browserTaskMessage() { throw new Error('message-getter-trap') },
    }),
    procedures: () => ({
      get names() { throw new Error('names-trap') },
      get specs() { throw new Error('specs-trap') },
    }),
  })
  assert.doesNotThrow(() => wiring.toolProviders[0].specs())
  const cardOut = await wiring.toolProviders[0].dispatch(
    { runId: 'r1', answerId: 'r1', browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } },
    { tool: 'egdesk_card_read', callId: 'c1', arguments: {} },
  )
  assert.equal(JSON.parse(cardOut.contentItems[0].text).lines[0], 'hello')
  assert.equal(pageWiring.createPageToolsWiring(null), null)
})
