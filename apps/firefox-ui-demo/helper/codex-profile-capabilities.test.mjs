// L1 c22: each Agent-profile app-server is probed on its OWN binary (dynamicTools, ephemeral, turn/steer, thread/delete), never inheriting the shared
// server's probe; thread/delete goes to the app-server that owns the thread and only when that binary has it. Also pinned: which pure-engine launch
// overrides a profile server gets next to the shared one. Mocks only: the child processes are fakes and the probe is injected.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createCodexEngineAdapter, describeCodexEngine } from './codex-engine-adapter.mjs'
import { publicEngineRow } from './engine-registry.mjs'
import { createCodexProfileAppServers } from './codex-profile-app-servers.mjs'
import { buildCodexAppServerLaunch, capabilitiesOf, createNativeCapabilityCache, inspectNativeCapabilities, recheckUnfinishedCapabilities, resolveCodexExecutable } from './egdesk-native-capabilities.mjs'

const A = 'codex-11111111', B = 'codex-22222222'
const PROOF = 'a'.repeat(64)
// what inspectNativeCapabilities returns for a build: A's binary has everything, B's only dynamic tools
const BINARIES = { '/bin/codex-a': { executable: '/bin/codex-a', version: '0.162.1', schemaMatch: true, dynamicTools: true, qaReadOnly: true, boardPeerContract: PROOF, threadDelete: true },
  '/bin/codex-b': { executable: '/bin/codex-b', version: '0.150.0', schemaMatch: false, dynamicTools: false, boardPeerContract: null, threadDelete: false } }

function rig({ env = { PATH: '/system/bin', HOME: '/user' }, sharedDelete = false, inspectLog = [], probe = null, signedOut = [], recheck = null, onChange = () => {} } = {}) {
  const homes = new Map([[A, { home: '/private/one', identity: 'one' }], [B, { home: '/private/two', identity: 'two' }]])
  const children = [], shared = []
  const binaryOf = id => (id === A ? '/bin/codex-a' : '/bin/codex-b')
  const pool = createCodexProfileAppServers({ env, cwd: '/workspace', executable: id => binaryOf(id),
    recheckCapabilities: recheck, onChange,
    inspectCapabilities: probe ?? (bin => { inspectLog.push(bin); return capabilitiesOf(BINARIES[bin]) }),
    // the shared server's contract would have been inherited before: it must not matter now
    getBoardPeerContract: () => 'f'.repeat(64),
    resolveHome: id => { if (!homes.has(id)) throw new Error('No slot'); return homes.get(id) },
    spawnChild(executable, args, options) {
      const child = new EventEmitter()
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), sent: [], executable, args, options })
      child.emitRpc = message => child.stdout.write(`${JSON.stringify(message)}\n`)
      child.stdin = new Writable({ write(data, _, done) {
        const message = JSON.parse(data.toString()); child.sent.push(message)
        if (message.method && message.id) queueMicrotask(() => child.emitRpc({ id: message.id, result: message.method === 'account/read' ? { account: signedOut.includes(options.env.CODEX_HOME) ? null : { type: 'chatgpt', email: `${options.env.CODEX_HOME.split('/').pop()}@example.org`, planType: 'plus' } }
          : message.method === 'model/list' ? { data: [], nextCursor: null } : {} }))
        done()
      } })
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true }
      children.push(child); return child
    } })
  const adapter = createCodexEngineAdapter({ profiles: pool, getThreadDelete: () => sharedDelete, getBoardPeerContract: () => 'e'.repeat(64),
    request: (...args) => { shared.push(args); return {} }, respond() {}, getOwnerKey: () => 'shared-owner' })
  return { pool, adapter, children, shared, inspectLog }
}
const sentMethods = child => child.sent.map(m => m.method).filter(Boolean)

test('(b) each profile server reports the capabilities of its OWN binary; the shared probe and a shared contract are never inherited', async () => {
  for (const sharedDelete of [true, false]) {
    const { pool, adapter } = rig({ sharedDelete })
    await adapter.ensureReady(A); await adapter.ensureReady(B)
    assert.deepEqual({ ...pool.capabilities(A) }, { version: '0.162.1', dynamicTools: true, qaReadOnly: true, ephemeral: true, turnSteer: true, threadDelete: true, boardPeerContract: PROOF, steer: false, steerContract: null, executable: '/bin/codex-a' })
    assert.deepEqual({ ...pool.capabilities(B) }, { version: '0.150.0', dynamicTools: false, qaReadOnly: false, ephemeral: false, turnSteer: false, threadDelete: false, boardPeerContract: null, steer: false, steerContract: null, executable: '/bin/codex-b' })
    assert.equal(adapter.boardPeerContract(A), PROOF, 'the steer proof is the binary\'s own, not the shared one')
    assert.equal(adapter.boardPeerContract(B), null, 'another build: no steer proof, whatever the shared server has')
    assert.equal(adapter.boardPeerContract('codex-default'), 'e'.repeat(64), 'the shared slot answers from the shared server\'s own contract: a separate answer')
    assert.deepEqual([adapter.threadDeleteSupported(A), adapter.threadDeleteSupported(B)], [true, false], `shared delete ${sharedDelete} changes nothing for a profile`)
    assert.equal(adapter.slotCapabilities(A).threadDelete, true); assert.equal(adapter.slotCapabilities('codex-default'), null)
    assert.equal(adapter.threadDeleteSupported('codex-default'), sharedDelete, 'the shared slot follows the shared probe, as before')
  }
  const sharedOn = rig({ sharedDelete: true })
  assert.equal(sharedOn.adapter.threadDeleteSupported(undefined), true, 'the shared slot still answers from the shared probe')
  assert.equal(rig({ sharedDelete: false }).adapter.threadDeleteSupported(undefined), false)
})

test('(b) a profile that is not ready claims nothing; a failed probe claims nothing and borrows no shared contract; without a probe configured the legacy hook is unchanged', async () => {
  const { pool, adapter } = rig()
  assert.deepEqual({ ...pool.capabilities(A) }, { version: null, dynamicTools: false, qaReadOnly: false, ephemeral: false, turnSteer: false, threadDelete: false, boardPeerContract: null, steer: false, steerContract: null, executable: null })
  assert.equal(adapter.threadDeleteSupported(A), false)
  const legacy = rig({ probe: () => { throw new Error('probe failed') } })
  await legacy.adapter.ensureReady(A)
  assert.equal(legacy.pool.capabilities(A).threadDelete, false); assert.equal(legacy.pool.capabilities(A).dynamicTools, false)
  assert.equal(legacy.adapter.boardPeerContract(A), null, 'a failed probe borrows nothing from the shared server')
  // no probe configured at all (older callers): exactly the previous behaviour
  const homes = { [A]: { home: '/private/one', identity: 'one' } }
  const old = createCodexProfileAppServers({ env: { PATH: '/p' }, cwd: '/w', executable: () => '/bin/codex-a', getBoardPeerContract: () => 'c'.repeat(64), resolveHome: id => homes[id],
    spawnChild(executable, args, options) {
      const child = new EventEmitter()
      Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough() })
      child.stdin = new Writable({ write(data, _, done) { const m = JSON.parse(data.toString()); if (m.method && m.id) queueMicrotask(() => child.stdout.write(`${JSON.stringify({ id: m.id, result: m.method === 'account/read' ? { account: { type: 'chatgpt', email: 'one@example.org', planType: 'plus' } } : m.method === 'model/list' ? { data: [], nextCursor: null } : {} })}\n`)); done() } })
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true }
      return child
    } })
  await old.ensureReady(A)
  assert.equal(old.boardPeerContract(A), 'c'.repeat(64)); assert.equal(old.capabilities(A).threadDelete, false, 'and it claims no capability it did not probe')
  await old.dispose()
})

test('(a) thread/delete goes to the app-server that owns the thread, only where its binary has it; the other server and the shared one see nothing', async () => {
  const { adapter, children, shared } = rig({ sharedDelete: true })
  await adapter.ensureReady(A); await adapter.ensureReady(B)
  const [a, b] = children
  const before = [a.sent.length, b.sent.length]
  await adapter.deleteThread('thread-on-a', A)
  assert.deepEqual(a.sent.slice(before[0]).map(m => [m.method, m.params]), [['thread/delete', { threadId: 'thread-on-a' }]])
  assert.equal(b.sent.length, before[1], 'the other profile\'s server was not asked'); assert.equal(shared.length, 0, 'nor the shared one')
  assert.throws(() => adapter.deleteThread('thread-on-b', B), { code: 'THREAD_DELETE_UNSUPPORTED' })
  assert.equal(b.sent.length, before[1], 'that binary has no thread/delete: nothing is sent')
  assert.equal(shared.length, 0)
})

test('probe cache: one probe per binary, again when the binary is replaced; a failed probe is not remembered', () => {
  const calls = []
  let size = 10, fail = false
  const cache = createNativeCapabilityCache({ stat: () => ({ size, mtimeMs: 1000 }), inspect: ({ executable }) => { calls.push(executable); if (fail) throw new Error('x'); return BINARIES['/bin/codex-a'] } })
  assert.equal(cache('/bin/codex-a').threadDelete, true); assert.equal(cache('/bin/codex-a').threadDelete, true)
  assert.deepEqual(calls, ['/bin/codex-a'], 'probed once')
  size = 11; cache('/bin/codex-a'); assert.equal(calls.length, 2, 'a replaced binary (size/mtime) is probed again')
  size = 12; fail = true; assert.equal(cache('/bin/codex-a'), null); assert.equal(cache('/bin/codex-a'), null); assert.equal(calls.length, 4, 'a failure is retried, not remembered')
  assert.equal(createNativeCapabilityCache({ stat: () => { throw new Error('gone') } })('/missing'), null)
  assert.equal(cache(''), null)
  assert.equal(capabilitiesOf(null), null)
})

// What a busy Mac does to the check of a Codex EG-Desk knows: `--version` or the spec does not come in time.
const busy = { version: true, spec: true }
const inspectBusy = ({ executable }) => inspectNativeCapabilities({ executable, env: {}, cwd: '/', fingerprint: () => 'b'.repeat(64), deleteProbe: () => null, steerProbe: () => null,
  run: () => (busy.version ? { status: null, stdout: '', error: new Error('ETIMEDOUT') } : { status: 0, stdout: 'codex-cli 0.180.0\n' }),
  probe: () => (busy.spec ? null : { contextContract: true, qaContract: true, schemaFingerprint: 'a'.repeat(64) }) })

test('probe cache: a check that did not finish is not remembered; what a finished one says is, tools or none', () => {
  let asked = 0
  const cache = createNativeCapabilityCache({ stat: () => ({ size: 1, mtimeMs: 1 }), inspect: options => { asked += 1; return inspectBusy(options) } })
  Object.assign(busy, { version: true, spec: true })
  assert.deepEqual([cache('/bin/codex').version, cache('/bin/codex').dynamicTools, cache('/bin/codex').unfinished, asked], [null, false, true, 3])
  busy.version = false
  assert.deepEqual([cache('/bin/codex').version, cache('/bin/codex').dynamicTools, cache('/bin/codex').unfinished, asked], ['0.180.0', false, true, 6])
  busy.spec = false
  assert.deepEqual([cache('/bin/codex').dynamicTools, cache('/bin/codex').unfinished, asked], [true, undefined, 7], 'finished: asked once')
  const unknown = inspectNativeCapabilities({ executable: '/bin/codex', env: {}, run: () => ({ status: 0, stdout: 'codex-cli 0.181.0\n' }), deleteProbe: () => null, steerProbe: () => null })
  assert.deepEqual([unknown.schemaMatch, unknown.unfinished], [false, undefined], 'a build that is not on the list is known not to be')
})

test('a check that did not finish is asked again while the same process of the same file runs', async () => {
  const world = (answers, extra = {}) => {
    const w = { timers: [], found: [], still: 0, stamp: 'file-1', current: true, asked: 0 }
    recheckUnfinishedCapabilities({ executable: '/bin/codex', unfinished: true }, { stamp: () => w.stamp, current: () => w.current, setTimer: (fn, ms) => { w.timers.push([fn, ms]) }, delays: [5, 30, 300],
      inspect: async () => { w.asked += 1; return answers.length > 1 ? answers.shift() : answers[0] }, found: native => w.found.push(native), still: () => { w.still += 1 }, ...extra })
    w.tick = async () => { const [fn, ms] = w.timers.shift(); await fn(); return ms }
    return w
  }
  const good = { executable: '/bin/codex', dynamicTools: true }, not = { unfinished: true }
  const soon = world([good])
  assert.equal(await soon.tick(), 5)
  assert.deepEqual([soon.found, soon.still, soon.timers.length], [[good], 0, 0], 'answered: not asked any more')
  const late = world([not, not, not, not, good])
  assert.deepEqual([await late.tick(), await late.tick(), await late.tick(), await late.tick(), await late.tick()], [5, 30, 300, 300, 300])
  assert.deepEqual([late.found, late.still, late.timers.length], [[good], 4, 0])
  const failing = world([good], { inspect: async () => { throw new Error('spawn EAGAIN') } })
  await failing.tick(); assert.deepEqual([failing.still, failing.timers.length], [1, 1])
  const gone = world([good]); gone.current = false; await gone.tick(); assert.deepEqual([gone.asked, gone.found, gone.timers.length], [0, [], 0], 'that process ended')
  const updated = world([good]); updated.stamp = 'file-2'; await updated.tick(); assert.deepEqual([updated.asked, updated.found, updated.timers.length], [0, [], 0], 'the file is another Codex now')
  for (const capabilities of [null, { executable: '/bin/codex' }, { executable: '/bin/codex', dynamicTools: true }]) {
    recheckUnfinishedCapabilities(capabilities, { stamp: () => 'file-1', setTimer: () => assert.fail('nothing to ask again') })
  }
})

test('a check that is being asked again ends with EG-Desk', { skip: process.platform === 'win32' }, async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-recheck-')), bin = path.join(dir, 'codex'), pidFile = path.join(dir, 'pid')
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(bin, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 4\n`, { mode: 0o755 }) // a Codex that does not answer
  const module = new URL('./egdesk-native-capabilities.mjs', import.meta.url).href
  const desk = spawn(process.execPath, ['--input-type=module', '-e', `import { statSync } from 'node:fs'
import { recheckUnfinishedCapabilities } from ${JSON.stringify(module)}
recheckUnfinishedCapabilities({ executable: ${JSON.stringify(bin)}, unfinished: true }, { delays: [1], found() {} })
setInterval(() => { if (statSync(${JSON.stringify(pidFile)}, { throwIfNoEntry: false })?.size) process.exit(0) }, 20)`], { stdio: 'ignore' })
  assert.equal(await new Promise(resolve => desk.on('close', resolve)), 0)
  const pid = Number(await readFile(pidFile, 'utf8')), alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
  assert.ok(pid > 1)
  for (let i = 0; i < 40 && alive(); i += 1) await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(alive(), false)
})

test("an added account's Codex opens its tools when the check comes through, without starting again", async () => {
  const waiting = []
  let changes = 0
  const { pool, adapter, children } = rig({ probe: bin => (bin === '/bin/codex-a' ? capabilitiesOf({ executable: bin, unfinished: true }) : capabilitiesOf(BINARIES[bin])),
    recheck: (capabilities, hooks) => waiting.push([capabilities, hooks]), onChange: () => { changes += 1 } })
  await adapter.ensureReady(A); await adapter.ensureReady(B)
  assert.deepEqual([pool.capabilities(A).dynamicTools, waiting.length, waiting[0][0].executable, waiting[0][1].current()], [false, 1, '/bin/codex-a', true])
  const before = changes
  waiting[0][1].found(capabilitiesOf(BINARIES['/bin/codex-a']))
  assert.deepEqual([pool.capabilities(A).dynamicTools, adapter.boardPeerContract(A), children.length], [true, PROOF, 2])
  assert.ok(changes > before, 'the screen hears of it')
  await pool.dispose()
  assert.equal(waiting[0][1].current(), false)
})

test('the bridge asks again for both kinds of account, and does not call a known Codex unsupported while its check is unfinished', async () => {
  const source = await readFile(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(source, /recheckCapabilities: \(capabilities, \{ current, found \}\) => recheckUnfinishedCapabilities\(capabilities, /)
  assert.match(source, /appServerProcess = child\n  recheckNativeCapabilities\(\)/)
  assert.match(source, /versionSupported: nativeCapabilities\.version && !nativeCapabilities\.unfinished \? nativeCapabilities\.schemaMatch : null,/)
  const row = check => publicEngineRow(describeCodexEngine({ ready: true, version: '0.180.0', versionSupported: null, versionCheck: check }))
  assert.equal(row('unfinished').versionCheck, 'unfinished')
  assert.equal(Object.hasOwn(row(null), 'versionCheck') || Object.hasOwn(row('else'), 'versionCheck'), false)
})

test('the probe runs once per binary through the profile pool (two launches of one binary, one probe)', async () => {
  const log = []
  const { adapter } = rig({ inspectLog: log, probe: (() => { const c = createNativeCapabilityCache({ stat: () => ({ size: 1, mtimeMs: 1 }), inspect: ({ executable }) => { log.push(executable); return BINARIES[executable] } }); return bin => c(bin) })() })
  await adapter.ensureReady(A); await adapter.ensureReady(B)
  assert.deepEqual(log, ['/bin/codex-a', '/bin/codex-b'])
})

test('(c) pure-engine launch overrides: a profile server gets the SAME model/effort/memory flags as the shared one (one builder), plus the file credential store; its environment is the OS whitelist plus its own CODEX_HOME', async () => {
  const env = { PATH: '/system/bin', HOME: '/user', CODEX_HOME: '/default', OPENAI_API_KEY: 'fake', EGDESK_CODEX_MODEL: 'model-x', EGDESK_CODEX_EFFORT: 'low', EGDESK_CODEX_DISABLE_MEMORIES: '1' }
  const { pool, children } = rig({ env })
  void pool.refresh(A).catch(() => {}); await new Promise(r => setImmediate(r))
  const shared = buildCodexAppServerLaunch({ env, listen: 'ws://127.0.0.1:1' }).args, profile = children[0].args
  assert.deepEqual(profile, [...shared.slice(0, -2), '--listen', 'stdio://', '-c', 'cli_auth_credentials_store=file'], 'same builder: a flag added there (L5\'s pure-engine config) reaches both servers')
  assert.deepEqual(shared.filter(a => a === '-c').length, 3)
  assert.deepEqual(children[0].options.env, { PATH: '/system/bin', HOME: '/user', CODEX_HOME: '/private/one' })
  assert.equal(children[0].options.shell, false); assert.equal(children[0].options.cwd, '/workspace')
  // what differs, as of this cycle: the shared server runs with the whole bridge environment and its default CODEX_HOME; no server has an mcp_servers override
  for (const args of [shared, profile]) assert.equal(args.some(a => /mcp_servers/.test(a)), false, 'no MCP override on either server yet (lane L5)')
  assert.equal(resolveCodexExecutable.length >= 0, true)
})

test('(b) a profile whose launch worked but is signed out claims nothing, though its binary probed fine; signing in is what turns the capabilities on', async () => {
  const inspectLog = [], { pool, adapter } = rig({ signedOut: ['/private/two'], inspectLog, probe: bin => { inspectLog.push(bin); return capabilitiesOf(BINARIES['/bin/codex-a']) } }) // every binary is fully capable: only the sign-in can switch it off
  await adapter.ensureReady(A)
  await assert.rejects(adapter.ensureReady(B), { code: 'ENGINE_LOGIN_REQUIRED' })
  assert.ok(inspectLog.includes('/bin/codex-b'), 'its binary was probed at launch')
  assert.deepEqual([pool.capabilities(B).threadDelete, pool.capabilities(B).dynamicTools, pool.capabilities(B).turnSteer], [false, false, false])
  assert.equal(pool.capabilities(A).threadDelete, true)
  assert.equal(adapter.threadDeleteSupported(B), false)
})
