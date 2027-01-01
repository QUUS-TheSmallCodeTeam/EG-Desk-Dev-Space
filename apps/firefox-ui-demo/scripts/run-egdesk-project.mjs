// A checkout can run its own matching desk without using the installed profile,
// main checkout, or default bridge. Only the normal app launcher installs the UI.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { inspectFirefoxInstall, inspectLoaderDirectory, fetchPinnedLoader, LOADER_UTILITY_FILES } from './verify-clean-profile-boot.mjs'
import { QA_MARKER_NAME, QA_MARKER_BYTES } from './egdesk-chat-qa-profile.mjs'
import { validateFirefoxProfile } from './validate-firefox-profile.mjs'
import { computeBridgeBuildHash } from '../helper/egdesk-bridge-build.mjs'
import { checkExistingOntologyBridge, prepareOntologyProfileBinding, readOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'

const script = fileURLToPath(import.meta.url)
const app = path.dirname(path.dirname(script))
const checkout = path.dirname(path.dirname(app))
const checkoutKey = root => createHash('sha256').update(root).digest('hex').slice(0, 20)
const key = checkoutKey(checkout)
const reserved = new Set([2828, 6000, 39217, 39218, 39219, 39228, 39229])
const safePort = n => Number.isInteger(n) && n >= 1024 && n <= 65535 && !reserved.has(n)
const usage = 'run-egdesk-project.mjs [--prepare (--loader-source DIR | --fetch-pinned-loader) | --t3-config | --t3-desk]'

function privatePath(p, directory) {
  const stat = fs.lstatSync(p)
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 1024) ||
      stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 || fs.realpathSync.native(p) !== p) {
    throw new Error('프로젝트 전용 경로와 접근 권한을 확인하세요.')
  }
  return p
}

async function reservePorts(ports = [0, 0]) {
  const held = []
  try {
    for (const port of ports) {
      const socket = net.createServer()
      await new Promise((resolve, reject) => {
        socket.once('error', reject)
        socket.listen({ host: '127.0.0.1', port, exclusive: true }, resolve)
      })
      held.push(socket)
      if (!safePort(socket.address().port)) throw new Error('전용 포트를 배정할 수 없습니다.')
    }
    return held.map(s => s.address().port)
  } finally {
    await Promise.all(held.map(s => new Promise(resolve => s.close(resolve))))
  }
}

function verifyLoader(dir, pin) {
  if (!path.isAbsolute(dir) || fs.realpathSync.native(dir) !== dir || !inspectLoaderDirectory(dir, pin).matchesPin) {
    throw new Error('작업 사본이 지정한 fx-autoconfig 원본이 필요합니다.')
  }
}

// Publish a complete directory in one rename. Never populate a pre-existing
// directory or let a manifest supply an executable, a profile path or a URL.
async function prepare(base, root, source, pin) {
  const stage = fs.mkdtempSync(path.join(base, '.preparing-'))
  try {
    const loader = source || (await fetchPinnedLoader({ dest: path.join(stage, 'loader') })).loaderSource
    verifyLoader(loader, pin)
    for (const dir of ['home', 'data', 'tmp', 'profile', 'profile/chrome', 'profile/chrome/utils']) {
      fs.mkdirSync(path.join(stage, dir), { mode: 0o700 })
    }
    const utils = path.join(stage, 'profile/chrome/utils')
    for (const name of LOADER_UTILITY_FILES) {
      fs.copyFileSync(path.join(loader, name), path.join(utils, name), fs.constants.COPYFILE_EXCL)
    }
    verifyLoader(utils, pin)
    if (!source) fs.rmSync(path.join(stage, 'loader'), { recursive: true })
    const create = (name, data) => fs.writeFileSync(path.join(stage, name), data, { mode: 0o600, flag: 'wx' })
    create('profile/' + QA_MARKER_NAME, QA_MARKER_BYTES)
    // A new T3 workspace opens onto the Desk. No saved session is fabricated.
    create('profile/user.js', 'user_pref("egdesk.project.startAtDesk", true);\n')
    create('project.json', JSON.stringify({ version: 1, key, ports: await reservePorts() }))
    fs.renameSync(stage, root)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

function pinnedNode() {
  const version = fs.readFileSync(path.join(app, '.node-version'), 'utf8').trim()
  if (!/^24\.\d+\.\d+$/.test(version)) throw new Error('고정 Node 버전을 확인하세요.')
  return path.join(app, '.tmp/node-runtime', 'node-v' + version + '-' + process.platform + '-' + process.arch, 'bin/node')
}

function projectPorts(root, expectedKey = key) {
  const manifest = JSON.parse(fs.readFileSync(privatePath(path.join(root, 'project.json'), false), 'utf8'))
  const ports = manifest.ports
  if (manifest.version !== 1 || manifest.key !== expectedKey || !Array.isArray(ports) ||
      ports.length !== 2 || ports[0] === ports[1] || !ports.every(safePort)) throw new Error('프로젝트 전용 포트 정보를 확인하세요.')
  return ports
}

// The port can be reused between T3 sessions. Only check local identity
// and health here. This never starts the app or prepares a profile.
export async function probeProjectDesk(env, origin) {
  const home = fs.realpathSync.native(env.HOME || os.homedir())
  const base = privatePath(path.join(home, '.egdesk-projects'), true)
  const source = env.EGDESK_PROJECT_DESK_ROOT
  if (source && (!path.isAbsolute(source) || fs.realpathSync.native(source) !== source)) return 'mismatch'
  const boundKey = source ? checkoutKey(source) : key
  const root = privatePath(path.join(base, boundKey), true)
  const [port] = projectPorts(root, boundKey)
  const profile = privatePath(path.join(root, 'profile'), true)
  if (origin !== 'http://127.0.0.1:' + port ||
      env.EGDESK_DATA_DIR !== privatePath(path.join(root, 'data'), true) ||
      readOntologyProfileBinding(profile).profileId !== env.EGDESK_PROJECT_DESK) return 'mismatch'
  // A pinned MCP runs from another folder. The desk is current when its bridge
  // matches the checkout that opened it, not when it matches the pinned copy.
  const expectedBuild = source ? computeBridgeBuildHash({ entry: path.join(source, 'apps/firefox-ui-demo/helper/codex-bridge-server.mjs') }) : undefined
  return (await checkExistingOntologyBridge({ profilePath: profile, port, expectedBuild })).state
}

export async function projectDesk(args, { env = process.env, pin, node = pinnedNode() } = {}) {
  const init = args[0] === '--prepare'
  const deskOnly = args[0] === '--t3-desk'
  const config = deskOnly || args[0] === '--t3-config'
  const fromDir = init && args.length === 3 && args[1] === '--loader-source' && args[2]
  const fetchPin = init && args.length === 2 && args[1] === '--fetch-pinned-loader'
  if (args.length && !fromDir && !fetchPin && !(config && args.length === 1)) throw new Error(usage)
  if (process.platform === 'win32') throw new Error('프로젝트 실행기는 macOS와 Linux에서 사용할 수 있습니다.')
  const home = fs.realpathSync.native(env.HOME || os.homedir())
  if (home === path.parse(home).root) throw new Error('개인 홈 폴더를 확인하세요.')
  const bin = env.EGDESK_FIREFOX_BIN || path.join(home, 'Applications/Firefox.app/Contents/MacOS/firefox')
  if (!config && (!path.isAbsolute(bin) || !inspectFirefoxInstall(bin, process.platform, pin).bootstrap?.matchesPin)) {
    throw new Error('이 작업 사본의 로더가 설치된 Firefox 실행 파일을 확인하세요.')
  }
  const base = path.join(home, '.egdesk-projects')
  if (init) fs.mkdirSync(base, { recursive: true, mode: 0o700 })
  const root = path.join(privatePath(base, true), key)
  if (init && !fs.lstatSync(root, { throwIfNoEntry: false })) await prepare(base, root, fromDir, pin)
  privatePath(root, true)
  const paths = ['home', 'data', 'tmp', 'profile', 'profile/chrome'].map(name => privatePath(path.join(root, name), true))
  const [privateHome, dataDir, temp, profile] = paths
  const ports = projectPorts(root)
  validateFirefoxProfile(profile)
  verifyLoader(path.join(profile, 'chrome/utils'), pin)
  const { profileId } = init ? prepareOntologyProfileBinding({ profilePath: profile, dataDir }) : readOntologyProfileBinding(profile)
  const [port, appPort] = ports
  const endpoint = 'http://127.0.0.1:' + port
  const childEnv = {
    HOME: privateHome, TMPDIR: temp, PATH: path.dirname(node) + path.delimiter + (env.PATH || '/usr/bin:/bin'),
    LANG: env.LANG || 'en_US.UTF-8', EGDESK_FIREFOX_PROFILE: profile, EGDESK_FIREFOX_MODE: 'normal',
    EGDESK_FIREFOX_BIN: bin, EGDESK_DATA_DIR: dataDir, EGDESK_ALLOW_FIREFOX_AUTO_UPDATE: '1',
    EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_BRIDGE_URL: endpoint, EGDESK_NODE: node,
    EGDESK_PROJECT_LOOK_PROFILE: profileId,
    EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dataDir, 'ontology/profiles'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profileId,
  }
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'MOZ_HEADLESS']) if (env[k]) childEnv[k] = env[k]
  const summary = { profileId, endpoint }
  if (init) return { prepared: true, ...summary }
  fs.accessSync(node, fs.constants.X_OK)
  const bridge = await checkExistingOntologyBridge({ profilePath: profile, port }).catch(error => {
    // The normal launcher rechecks the build and handles an idle bridge
    // belonging to this same profile and checkout. Config is read-only.
    if (!config && error.code === 'BRIDGE_BUILD_MISMATCH') return { state: 'stale' }
    throw error
  })
  if (config) {
    const cli = path.join(checkout, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki.mjs')
    const entries = JSON.parse(execFileSync(node, [cli, 't3-mcp-config', '--this-checkout', '--with-ontology', '--with-desk'],
      { cwd: checkout, env: childEnv, encoding: 'utf8', timeout: 10000 }))
    // The wiki's decision log and current-state observations also belong to
    // this project. Pinning only the read-only ontology would leave them behind.
    for (const { server } of entries) server.env.EGDESK_DATA_DIR = dataDir
    const desk = entries.find(entry => entry.name === 'egdesk')
    desk.server.env.EGDESK_PROJECT_DESK = profileId
    desk.server.env.EGDESK_PROJECT_DESK_ROOT = checkout
    if (deskOnly) return { ...desk, name: 'egdesk-project' }
    return entries
  }
  if (bridge.state === 'absent') await reservePorts(ports)
  return { launch: path.join(app, 'scripts/run-firefox-mcp-target.sh'), env: childEnv, ...summary }
}

if (path.resolve(process.argv[1] || '') === script) {
  try {
    const plan = await projectDesk(process.argv.slice(2))
    if (!plan.launch) console.log(JSON.stringify(plan, null, 2))
    else {
      const child = spawn(plan.launch, ['--normal', 'about:blank'], { cwd: app, env: plan.env, stdio: 'inherit' })
      const stop = () => child.kill('SIGTERM')
      process.once('SIGTERM', stop)
      process.once('SIGINT', stop)
      process.exitCode = await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', code => resolve(code ?? 1))
      })
    }
  } catch (error) {
    console.error(error.code === 'ENOENT' ? '전용 폴더, 로더, 고정 Node를 확인하세요. 처음이라면 ' + usage : error.message)
    process.exitCode = 1
  }
}
