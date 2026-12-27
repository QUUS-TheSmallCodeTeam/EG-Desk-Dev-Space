// A bridge that is gone without a goodbye (kill -9, a crash) leaves no engine behind on the engine port. Real processes run here:
// a stand-in engine, an isolated home and data folder and free loopback ports. Only processes this test started get a signal.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineEndingWithBridge } from './egdesk-native-capabilities.mjs'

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

// Listens where it is told and, like Codex in the middle of an answer, ends only at the second SIGTERM.
const ENGINE = `#!${process.execPath}
const { appendFileSync } = require('node:fs'), { createServer } = require('node:http'), { createHash } = require('node:crypto')
if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9-fake'); process.exit(0) }
if (process.argv[2] !== 'app-server' || !process.argv.includes('--listen')) process.exit(1)
let terms = 0; process.on('SIGTERM', () => { if (++terms === (Number(process.env.EGDESK_TEST_TERMS) || 1)) process.exit(0) })
const answer = { initialize: { userAgent: 'fake/9.9.9' }, 'account/read': { account: null, requiresOpenaiAuth: true } }
const server = createServer().on('upgrade', (request, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\\r\\n\\r\\n')
  let left = Buffer.alloc(0)
  socket.on('error', () => {}).on('data', chunk => {
    left = Buffer.concat([left, chunk])
    for (;;) {
      if (left.length < 6) return
      let size = left[1] & 127, at = 2
      if (size === 126) { size = left.readUInt16BE(2); at = 4 }
      if (left.length < at + 4 + size) return
      const mask = left.subarray(at, at + 4), text = Buffer.from(left.subarray(at + 4, at + 4 + size).map((byte, i) => byte ^ mask[i % 4])).toString()
      const op = left[0] & 15; left = left.subarray(at + 4 + size)
      if (op !== 1) continue
      const message = JSON.parse(text); if (message.id === undefined) continue
      const body = Buffer.from(JSON.stringify({ id: message.id, result: answer[message.method] ?? {} }))
      socket.write(Buffer.concat([body.length < 126 ? Buffer.from([129, body.length]) : Buffer.from([129, 126, body.length >> 8, body.length & 255]), body]))
    }
  })
})
server.listen(Number(new URL(process.argv[process.argv.indexOf('--listen') + 1]).port), '127.0.0.1', () => appendFileSync(process.env.EGDESK_DATA_DIR + '/engines', process.pid + '\\n'))
`
async function desk(t, extra = {}) {
  const dir = temp(t), engine = path.join(dir, 'fake-codex'), data = path.join(dir, 'data')
  fs.writeFileSync(engine, ENGINE, { mode: 0o755 })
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
