// A T3-initiated bridge uses the app's existing port and data lock. Firefox can
// claim that port before opening, and only the bridge launched for T3 drains.
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const wrapper = 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'
const sha = /^[a-f0-9]{40}$/
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function read(file) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size > 4096 || stat.uid !== process.getuid() || (stat.mode & 0o077)) return null
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch { return null }
}
function write(file, value) {
  const draft = file + '.' + randomUUID()
  try {
    fs.writeFileSync(draft, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    fs.renameSync(draft, file)
  } finally { fs.rmSync(draft, { force: true }) }
}
function base(env) {
  const dir = path.join(fs.realpathSync(env.HOME), '.local/share/egdesk-dev-wiki/bridge')
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
  return stat?.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077) && fs.realpathSync(dir) === dir ? dir : null
}
function store(env) {
  try {
    const dir = base(env)
    if (!dir) return null
    const saved = read(path.join(dir, 'config.json'))
    if (!Number.isInteger(saved?.port) || saved.port < 1024 || saved.port > 65535 ||
        (saved.dataDir && (!path.isAbsolute(saved.dataDir) || fs.realpathSync(saved.dataDir) !== saved.dataDir))) return null
    return { ...saved, dir }
  } catch { return null }
}
function record(dir, name) { return path.join(dir, name + '.json') }
function priority(dir) {
  const at = read(record(dir, 'app'))?.at
  return Number.isSafeInteger(at) && Date.now() - at < 60_000
}
function release(dir) {
  try {
    const location = fs.realpathSync(path.join(dir, '../current/release'))
    const commit = path.basename(location)
    return sha.test(commit) && path.dirname(location) === path.resolve(dir, '../releases') ? { commit, location } : null
  } catch { return null }
}
function alive(dir) {
  const worker = read(record(dir, 'worker'))
  if (!Number.isSafeInteger(worker?.pid) || worker.pid < 2) return null
  try { process.kill(worker.pid, 0) } catch { return null }
  // The record outlives a crash, and by then its number can belong to another program. Where ps is refused, it counts as the bridge.
  const { status, stdout } = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(worker.pid)], { encoding: 'utf8', timeout: 1000 })
  return status === 0 && !stdout.includes('codex-bridge-server.mjs') ? null : worker
}
function onPort(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const end = connected => { socket.destroy(); resolve(connected) }
    socket.setTimeout(160)
    socket.once('timeout', () => end(true))
    socket.once('connect', () => end(true))
    socket.once('error', error => end(error.code !== 'ECONNREFUSED'))
  })
}

/** The process of the bridge T3 started, while it runs. */
export function managedBridgePid(env = process.env) {
  try { return alive(base(env))?.pid ?? null } catch { return null }
}

export function writeManagedBridgeConfig(env, wanted) {
  const dir = base(env)
  if (!dir) throw new Error('개발 위키 서버 설정 폴더를 확인해 주세요.')
  write(record(dir, 'config'), wanted)
}

export function kickManagedBridge(env = process.env) {
  if (env.EGDESK_BRIDGE_URL || env.EGDESK_BRIDGE_PORT || env.EGDESK_PROJECT_DESK) return
  const configured = store(env)
  if (!configured || configured.enabled === false || priority(configured.dir) || alive(configured.dir)) return
  const next = release(configured.dir)
  if (!next || fs.realpathSync(root) !== next.location) {
    // An already-open MCP can request a restart, with the current code.
    if (!next || !fs.existsSync(path.join(next.location, wrapper))) return
  }
  const node = path.join(configured.dir, '..', 'node')
  const helper = path.join(next.location, 'apps/firefox-ui-demo/helper/egdesk-managed-bridge.mjs')
  const child = spawn(node, ['--no-warnings', helper, 'kick'], { cwd: next.location, detached: true, stdio: 'ignore',
    env: { HOME: env.HOME, PATH: env.PATH ?? '/usr/bin:/bin', LANG: env.LANG ?? 'en_US.UTF-8',
      ...(env.TMPDIR && { TMPDIR: env.TMPDIR }), ...(env.XDG_STATE_HOME && { XDG_STATE_HOME: env.XDG_STATE_HOME }) } })
  child.on('error', () => {})
  child.unref()
}
async function start(env) {
  const active = store(env)
  if (!active || active.enabled === false || priority(active.dir) || alive(active.dir)) return
  const next = release(active.dir)
  if (!next || next.location !== root || await onPort(active.port) || priority(active.dir)) return
  const node = path.join(active.dir, '..', 'node')
  const runner = path.join(next.location, 'apps/firefox-ui-demo/scripts/run-codex-bridge.sh')
  const child = spawn('/bin/bash', [runner], { cwd: next.location, stdio: 'ignore', env: {
    ...env, EGDESK_NODE: node, EGDESK_BRIDGE_PORT: String(active.port), EGDESK_APP_SERVER_PORT: String(active.port + 1),
    EGDESK_DEV_WIKI_MANAGED_BRIDGE: next.commit, EGDESK_BRIDGE_MAX_RESTARTS: '0',
    EGDESK_DECISION_RELAY: 'on', EGDESK_GRACEFUL_EXIT: 'on',
    ...(active.dataDir && { EGDESK_DATA_DIR: active.dataDir }),
  } })
  child.on('error', () => {})
}

/** The normal Firefox launcher calls this before looking at the port. */
async function yieldToApp(env) {
  const active = store(env)
  if (!active || active.port !== Number(env.EGDESK_BRIDGE_PORT ?? '39218')) return
  if (active.dataDir && active.dataDir !== env.EGDESK_DATA_DIR) return
  write(record(active.dir, 'app'), { at: Date.now() })
  const deadline = Date.now() + 30_000
  for (let worker = alive(active.dir); worker; worker = alive(active.dir)) {
    if (Date.now() >= deadline) throw new Error('개발 위키가 켠 서버에서 대화나 터미널이 아직 돌고 있어요. 끝난 뒤 이지데스크를 다시 열어 주세요.')
    await sleep(100)
  }
}

/** Call before opening any app stores, with the supervisor holding bridge.lock. */
export function managedBridgeWorker(env = process.env) {
  const started = env.EGDESK_DEV_WIKI_MANAGED_BRIDGE
  if (!sha.test(started ?? '')) return null
  const active = store(env)
  // The app asked for the port, or the person turned this bridge off.
  const claimed = () => read(record(active.dir, 'config'))?.enabled === false || priority(active.dir)
  const current = () => release(active.dir)?.commit === started
  if (!active || release(active.dir)?.location !== root || claimed() || !current()) return { ready: false }
  const worker = record(active.dir, 'worker')
  write(worker, { pid: process.pid, commit: started })
  process.once('exit', () => {
    try { if (read(worker)?.pid === process.pid) fs.rmSync(worker, { force: true }) } catch { /* stale PID is ignored on the next start */ }
  })
  if (claimed() || !current()) return { ready: false }
  return { ready: true, watch(server, shutdown, { windows, work, closeWindows }) {
    const timer = setInterval(() => {
      // A new release waits until the last EG-Desk window on this bridge is closed.
      if (!claimed() && (current() || windows() > 0)) return
      // A turn or a terminal the person started here is not cut short. Unreadable counts as running.
      if (work() !== 0) return
      clearInterval(timer)
      // Stop admitting connections. Wait for ordinary HTTP replies before
      // disposing the bridge and its shared app data. An event stream never ends
      // by itself: left open, the window would stay on a bridge that refuses it.
      server.close(() => { void shutdown() })
      closeWindows()
      server.closeIdleConnections?.()
    }, 350)
    timer.unref()
  } }
}

const direct = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (direct && ['kick', 'yield'].includes(process.argv[2])) {
  try { await (process.argv[2] === 'kick' ? start(process.env) : yieldToApp(process.env)) }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
}
