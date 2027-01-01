// The bridge T3 starts, and when it gives its port back while an EG-Desk window is on it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const SOURCE = fileURLToPath(new URL('./egdesk-managed-bridge.mjs', import.meta.url))
const ONE = '1'.repeat(40), TWO = '2'.repeat(40)
const POSIX = { skip: process.platform === 'win32' }
const until = async (check, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await sleep(30) } return false }

// The module as T3 runs it: inside an installed release of its own home folder.
async function managed(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-managed-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const base = path.join(home, '.local/share/egdesk-dev-wiki'), bridge = path.join(base, 'bridge')
  const helper = path.join(base, 'releases', ONE, 'apps/firefox-ui-demo/helper')
  for (const dir of [helper, bridge, path.join(base, 'releases', TWO), path.join(base, 'current')]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.copyFileSync(SOURCE, path.join(helper, 'egdesk-managed-bridge.mjs'))
  const place = commit => { fs.rmSync(path.join(base, 'current/release'), { force: true }); fs.symlinkSync('../releases/' + commit, path.join(base, 'current/release')) }
  const write = (name, value) => fs.writeFileSync(path.join(bridge, name + '.json'), JSON.stringify(value), { mode: 0o600 })
  place(ONE)

  const streams = new Set()
  const server = http.createServer((req, res) => {
    if (req.url !== '/events') { res.end('ok'); return }
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': on\n\n')
    streams.add(res); res.once('close', () => streams.delete(res))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  write('config', { port, enabled: true })
  const { managedBridgeWorker } = await import(pathToFileURL(path.join(helper, 'egdesk-managed-bridge.mjs')).href)
  const worker = managedBridgeWorker({ HOME: home, EGDESK_DEV_WIKI_MANAGED_BRIDGE: ONE })
  assert.equal(worker.ready, true)
  const at = { ended: false, work: 0 }
  worker.watch(server, () => { at.ended = true }, { windows: () => streams.size, work: () => at.work, closeWindows: () => { for (const res of [...streams]) res.destroy() } })
  t.after(() => { for (const res of streams) res.destroy(); server.close(); server.closeAllConnections() })

  const answers = () => fetch(`http://127.0.0.1:${port}/`, { headers: { connection: 'close' } }).then(res => res.ok, () => false)
  const openWindow = async () => {
    const view = { closed: false }
    view.request = http.get({ host: '127.0.0.1', port, path: '/events', agent: false }, res => { res.on('error', () => {}); res.resume(); res.once('close', () => { view.closed = true }) })
    view.request.on('error', () => {})
    assert.ok(await until(() => streams.size > 0))
    return view
  }
  // What the launcher runs before it opens the app: the exit code, and how long it took.
  const askForPort = () => new Promise(resolve => {
    const from = Date.now(), asked = spawn(process.execPath, ['--no-warnings', path.join(helper, 'egdesk-managed-bridge.mjs'), 'yield'],
      { env: { HOME: home, PATH: '/usr/bin:/bin', EGDESK_BRIDGE_PORT: String(port) }, stdio: 'ignore' })
    t.after(() => asked.kill('SIGKILL'))
    asked.once('exit', code => resolve({ code, ms: Date.now() - from }))
  })
  return { at, place, write, answers, openWindow, askForPort }
}

test('the app gets the port back while a window is open on the bridge T3 started', POSIX, async t => {
  const fx = await managed(t), view = await fx.openWindow()
  fx.write('app', { at: Date.now() })
  assert.ok(await until(() => fx.at.ended), 'it ends without waiting for the window to be closed')
  assert.ok(await until(() => view.closed), 'the window sees that it has to connect again')
  assert.equal(await fx.answers(), false)
})

test('a new release waits until the window is closed, and is taken at once without one', POSIX, async t => {
  const fx = await managed(t), view = await fx.openWindow()
  fx.place(TWO)
  await sleep(900)
  assert.deepEqual([fx.at.ended, view.closed, await fx.answers()], [false, false, true], 'the person keeps working')
  view.request.destroy()
  assert.ok(await until(() => fx.at.ended))
  const alone = await managed(t)
  alone.place(TWO)
  assert.ok(await until(() => alone.at.ended))
})

test('a turn or a terminal in it is not cut short, and it stays when the app stopped waiting', POSIX, async t => {
  const fx = await managed(t)
  for (const work of [1, null]) {
    fx.at.work = work
    fx.write('app', { at: Date.now() })
    await sleep(900)
    assert.deepEqual([fx.at.ended, await fx.answers()], [false, true], `work: ${work}`)
  }
  fx.write('app', { at: Date.now() - 61_000 })
  fx.at.work = 0
  await sleep(900)
  assert.deepEqual([fx.at.ended, await fx.answers()], [false, true], 'the request of the app is over')
  fx.write('app', { at: Date.now() })
  assert.ok(await until(() => fx.at.ended))
})

test('after a crash, another program with the same number does not hold up the app', POSIX, async t => {
  const fx = await managed(t)
  // It runs until it is killed. Only the second one is a bridge.
  const program = name => { const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', name], { stdio: 'ignore' }); t.after(() => child.kill('SIGKILL')); return child }
  fx.write('worker', { pid: program('another-program.mjs').pid, commit: ONE })
  const free = await fx.askForPort()
  assert.equal(free.code, 0)
  assert.ok(free.ms < 5000, `${free.ms} ms`)
  const bridge = program('/somewhere/helper/codex-bridge-server.mjs')
  fx.write('worker', { pid: bridge.pid, commit: ONE })
  const asked = fx.askForPort()
  assert.equal(await Promise.race([asked, sleep(1500, 'waiting')]), 'waiting')
  bridge.kill('SIGKILL')
  assert.equal((await asked).code, 0)
})
