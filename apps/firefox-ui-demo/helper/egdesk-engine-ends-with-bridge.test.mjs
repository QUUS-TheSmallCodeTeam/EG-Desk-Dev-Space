// A bridge that is gone without a goodbye (kill -9, a crash) leaves no engine behind on the engine port. Real processes run here:
// a stand-in engine, an isolated home and data folder and free loopback ports. Only processes this test started get a signal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineEndingWithBridge } from './egdesk-native-capabilities.mjs'
import { fakeCodexProgram } from '../scripts/egdesk-fake-codex-ws.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const POSIX = { skip: process.platform === 'win32' }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const until = async (check, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const value = await check(); if (value) return value; if (Date.now() > end) assert.fail(what); await sleep(25) } }
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const freePort = () => new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const children = pid => { try { return execFileSync('/usr/bin/pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n').map(Number) } catch { return [] } }
function temp(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-engine-end-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
function start(t, executable, args, env = process.env) {
  const { command, args: argv, stdin } = engineEndingWithBridge(executable, args), out = { text: '', error: '' }
  const child = spawn(command, argv, { env, stdio: [stdin, 'pipe', 'pipe'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  child.stdout.on('data', chunk => { out.text += chunk }); child.stderr.on('data', chunk => { out.error += chunk })
  return { child, out, closed: new Promise(resolve => child.once('close', (code, signal) => resolve([code, signal]))) }
}

test('the engine keeps its own PID, arguments, output, signals and exit code, and no watcher stays behind', POSIX, async t => {
  const odd = ['a b', "it's", '$HOME', '', '--listen', '한글\n둘째 줄']
  const plain = start(t, process.execPath, ['-e', 'console.log(JSON.stringify([process.pid, process.ppid, process.argv.slice(1)])); console.error("err"); process.exitCode = 7', '--', ...odd])
  assert.deepEqual(await plain.closed, [7, null])
  assert.deepEqual(JSON.parse(plain.out.text), [plain.child.pid, process.pid, odd])
  assert.equal(plain.out.error, 'err\n', 'the shell adds nothing')

  const long = start(t, '/bin/sleep', ['30'])
  const watcher = (await until(() => { const found = children(long.child.pid); return found.length === 1 && found }, 'one watcher'))[0]
  long.child.kill('SIGTERM')
  assert.deepEqual(await long.closed, [null, 'SIGTERM'], 'the signal reaches the engine itself')
  await until(() => !alive(watcher), 'the watcher ended with its engine')
  // A shell starts background jobs with Ctrl-C turned off; the engine and the commands it runs must not inherit that.
  const interrupted = start(t, '/bin/sleep', ['30'])
  await until(() => children(interrupted.child.pid).length === 1, 'started')
  interrupted.child.kill('SIGINT')
  assert.deepEqual(await interrupted.closed, [null, 'SIGINT'])
  const missing = start(t, '/nonexistent/engine', [])
  assert.notEqual((await missing.closed)[0], 0)
})

test('an engine that ends at once leaves a watcher that signals nobody', POSIX, async t => {
  const file = path.join(temp(t), 'signals'), { command, args } = engineEndingWithBridge('/usr/bin/false', [])
  // The watcher as it is, but it writes down whom it would signal.
  const noted = args.map(arg => arg.replaceAll('kill -TERM', `echo >>'${file}'`))
  assert.notDeepEqual(noted, args)
  await Promise.all(Array.from({ length: 40 }, () => new Promise(resolve => spawn(command, noted, { stdio: ['pipe', 'ignore', 'ignore'] }).once('close', resolve))))
  await sleep(1500)
  assert.equal(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', '')
})

test('Windows starts the engine as before', () => {
  assert.deepEqual(engineEndingWithBridge('C:\\codex.exe', ['app-server'], { platform: 'win32' }), { command: 'C:\\codex.exe', args: ['app-server'], stdin: 'ignore' })
})

test('the signed-in practice desk can show its sample account but cannot start a chat or a turn', POSIX, async t => {
  const dir = temp(t), engine = path.join(dir, 'practice.cjs')
  fs.writeFileSync(engine, fakeCodexProgram({ signedIn: true, recordPid: true }))
  const url = `ws://127.0.0.1:${await freePort()}`
  const { child, closed } = start(t, process.execPath, [engine, 'app-server', '--listen', url],
    { HOME: dir, EGDESK_DATA_DIR: dir, PATH: '/usr/bin:/bin' })
  await until(() => fs.existsSync(path.join(dir, 'engines')), 'sample account is ready')
  const ws = new WebSocket(url)
  t.after(() => ws.close())
  const options = { signal: AbortSignal.timeout(5000) }
  await once(ws, 'open', options)
  let id = 0
  async function request(method) {
    const reply = once(ws, 'message', options)
    const body = JSON.stringify({ id: ++id, method })
    ws.send(body.padEnd(127)) // exercise the two-byte payload length
    const answer = JSON.parse((await reply)[0].data)
    assert.equal(answer.id, id)
    return answer
  }
  assert.equal((await request('getAuthStatus')).result.authMethod, 'chatgpt')
  assert.equal((await request('account/read')).result.account.email, 'fixture@example.invalid')
  for (const method of ['thread/start', 'turn/start', 'account/login/start']) {
    assert.equal((await request(method)).error.code, -32601)
  }
  ws.close()
  child.kill('SIGTERM')
  assert.deepEqual(await closed, [0, null])
})

async function desk(t, extra = {}) {
  const dir = temp(t), engine = path.join(dir, 'fake-codex'), data = path.join(dir, 'data')
  fs.writeFileSync(engine, fakeCodexProgram({ recordPid: true }), { mode: 0o755 })
  for (const name of ['home', 'data', 'tmp']) fs.mkdirSync(path.join(dir, name), { mode: 0o700 })
  const port = await freePort(), started = []
  const env = { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), EGDESK_DATA_DIR: data, EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(await freePort()),
    EGDESK_CODEX_BIN: engine, EGDESK_CLAUDE_BIN: '/nonexistent/claude', EGDESK_ENGINE_ANTIGRAVITY: 'off', ...extra }
  const engines = () => { try { return fs.readFileSync(path.join(data, 'engines'), 'utf8').trim().split('\n').map(Number) } catch { return [] } }
  t.after(async () => { for (const child of started) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); for (const pid of engines()) if (alive(pid) && execFileSync('/bin/ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).includes(dir)) process.kill(pid, 'SIGKILL') })
  return { engines, bridge() { const child = spawn(process.execPath, [path.join(HERE, 'codex-bridge-server.mjs')], { cwd: path.join(HERE, '..'), env, stdio: 'ignore' }); started.push(child); return child },
    ready: () => fetch(`http://127.0.0.1:${port}/health`).then(r => r.json(), () => null).then(health => health?.appServerReady === true) }
}

for (const terms of ['1', '2']) test(`after kill -9 the next bridge can use its engine at once (${terms === '1' ? 'idle' : 'in the middle of an answer'})`, POSIX, async t => {
  const d = await desk(t, { EGDESK_TEST_TERMS: terms })
  const first = d.bridge(); await until(d.ready, 'the first engine is ready')
  first.kill('SIGKILL')
  await sleep(1000) // run-codex-bridge.sh waits about this long
  const [left] = d.engines()
  d.bridge()
  // A left engine answers the next bridge for a moment too, so being ready is not enough: it must be the bridge's own engine.
  await until(() => d.engines().length === 2, 'the next bridge has its own engine', 10000); await until(d.ready, 'and it is ready')
  assert.deepEqual([alive(left), alive(d.engines()[1])], [false, true])
})

test('an engine that dies alone is started again, and an ordinary end leaves nothing', POSIX, async t => {
  const d = await desk(t, { EGDESK_GRACEFUL_EXIT: 'on' }), bridge = d.bridge()
  await until(d.ready, 'ready')
  process.kill(d.engines()[0], 'SIGKILL')
  await until(() => d.engines().length === 2, 'the engine is started again'); await until(d.ready, 'ready again')
  const last = d.engines()[1], watchers = children(last)
  bridge.kill('SIGTERM'); await until(() => bridge.exitCode === 0, 'the bridge ended')
  await until(() => ![...d.engines(), ...watchers].some(alive), 'nothing is left')
})
