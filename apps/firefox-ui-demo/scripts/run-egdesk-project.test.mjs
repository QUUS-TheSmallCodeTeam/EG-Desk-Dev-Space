import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { probeProjectDesk, projectDesk } from './run-egdesk-project.mjs'
import { computeBridgeBuildHash } from '../helper/egdesk-bridge-build.mjs'
import { prepareOntologyProfileBinding } from '../helper/egdesk-ontology-http.mjs'
import { startEgdeskStdioMcp } from '../helper/egdesk-mcp-stdio.mjs'
import { inspectSqliteRuntime } from '../helper/egdesk-sqlite-runtime.mjs'
import { firefoxInstallPaths, LOADER_UTILITY_FILES } from './verify-clean-profile-boot.mjs'

const local = (name, run) => test(name, { skip: process.platform === 'win32' }, run)
function fixture(t) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-local-')))
  t.after(() => fs.rmSync(home, { force: true, recursive: true }))
  const bin = path.join(home, 'application/Contents/MacOS/firefox')
  const source = path.join(home, 'loader')
  const guard = path.join(home, 'ordinary')
  const pin = { sha256: {} }
  const write = (file, name) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, name)
    pin.sha256[name] = createHash('sha256').update(name).digest('hex')
  }
  write(bin, 'fake')
  write(path.join(guard, 'keep'), 'unchanged')
  const installed = firefoxInstallPaths(bin)
  write(installed.configJs, 'program/config.js')
  write(installed.configPrefs, 'program/defaults/pref/config-prefs.js')
  for (const file of LOADER_UTILITY_FILES) write(path.join(source, file), 'profile/chrome/utils/' + file)
  const env = { HOME: home, EGDESK_FIREFOX_BIN: bin, EGDESK_DATA_DIR: guard, EGDESK_FIREFOX_PROFILE: guard,
    EGDESK_BRIDGE_URL: 'http://127.0.0.1:39218', EGDESK_FIREFOX_MODE: 'automation', MOZ_MARIONETTE: '1',
    EGDESK_DEV_WIKI_TEAM_COMMANDS: 'on', EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'f'.repeat(64) }
  const plan = (...args) => projectDesk(args, { env, pin, node: process.execPath })
  const prepare = () => plan('--prepare', '--loader-source', source)
  return { plan, prepare, home, source, guard, installed }
}

local('같은 작업 사본과 전용 프로필만 다시 쓰고 T3용 두 명령을 같은 브리지에 맞춘다', async t => {
  const { plan, prepare, guard, home } = fixture(t)
  await assert.rejects(plan(), { code: 'ENOENT' })
  const first = await prepare()
  assert.deepEqual(await prepare(), first)
  const launch = await plan()
  const { env, endpoint, profileId } = launch
  assert.equal(endpoint, first.endpoint)
  assert.notEqual(endpoint, 'http://127.0.0.1:39218')
  assert.notEqual(env.EGDESK_APP_SERVER_PORT, env.EGDESK_BRIDGE_PORT)
  assert.equal(env.EGDESK_FIREFOX_MODE, 'normal')
  assert.equal(env.EGDESK_PROJECT_LOOK_PROFILE, profileId)
  assert.equal(fs.readFileSync(path.join(env.EGDESK_FIREFOX_PROFILE, 'user.js'), 'utf8'),
    'user_pref("egdesk.project.startAtDesk", true);\n')
  assert.equal(env.MOZ_MARIONETTE, undefined)
  assert.equal(env.EGDESK_DEV_WIKI_TEAM_COMMANDS, undefined)
  for (const dir of [env.HOME, env.TMPDIR, env.EGDESK_DATA_DIR, env.EGDESK_FIREFOX_PROFILE]) {
    assert.ok(dir.startsWith(path.join(home, '.egdesk-projects') + path.sep))
    assert.equal(fs.statSync(dir).mode & 0o077, 0)
  }
  const configs = await plan('--t3-config')
  const command = fileURLToPath(new URL('../../../plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki', import.meta.url))
  assert.deepEqual(configs.map(c => c.server.command), [command, command])
  assert.deepEqual(configs.map(c => c.server.env.EGDESK_BRIDGE_URL), [endpoint, endpoint])
  assert.deepEqual(configs.map(c => c.server.env.EGDESK_DATA_DIR), [env.EGDESK_DATA_DIR, env.EGDESK_DATA_DIR])
  assert.equal(configs[0].server.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, profileId)
  assert.equal(configs[1].server.env.EGDESK_PROJECT_DESK, profileId)
  assert.equal(configs[1].server.env.EGDESK_PROJECT_DESK_ROOT, fileURLToPath(new URL('../../../', import.meta.url)).slice(0, -1))
  assert.equal(configs[0].server.env.EGDESK_PROJECT_DESK_ROOT, undefined)
  assert.equal(configs[1].server.env.EGDESK_PROJECT_LOOK_PROFILE, undefined)
  assert.equal(configs[0].server.env.EGDESK_PROJECT_DESK, undefined)
  assert.deepEqual(await plan('--t3-desk'), { ...configs[1], name: 'egdesk-project' })
  assert.equal(configs[0].server.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, path.join(env.EGDESK_DATA_DIR, 'ontology/profiles'))
  assert.equal(JSON.stringify(configs).includes('token'), false)
  assert.deepEqual(fs.readdirSync(guard), ['keep'])
  assert.equal(fs.readFileSync(path.join(guard, 'keep'), 'utf8'), 'unchanged')
})

local('설치판이나 로더가 다르면 프로필을 만들지 않고 기존 설치를 수정하지 않는다', async t => {
  const { plan, prepare, source, home, installed } = fixture(t)
  await assert.rejects(plan('--prepare'), /--loader-source/)
  await assert.rejects(plan('--t3-config', '--prepare'), /--loader-source/)
  await assert.rejects(plan('--loader-source', source), /--prepare/)
  fs.writeFileSync(path.join(source, LOADER_UTILITY_FILES[0]), 'other')
  await assert.rejects(prepare(), /fx-autoconfig/)
  assert.deepEqual(fs.readdirSync(path.join(home, '.egdesk-projects')), [])
  fs.writeFileSync(installed.configJs, 'other')
  await assert.rejects(prepare(), /Firefox/)
  assert.equal(fs.readFileSync(installed.configJs, 'utf8'), 'other')
})

local('연결한 개인 폴더, 변경한 로더, 운영 포트를 가리키는 저장값은 실행하지 않는다', async t => {
  const { plan, prepare, guard } = fixture(t)
  await prepare()
  const { env } = await plan()
  const utils = path.join(env.EGDESK_FIREFOX_PROFILE, 'chrome/utils')
  const saved = path.join(env.EGDESK_FIREFOX_PROFILE, 'chrome/hidden')
  fs.renameSync(utils, saved)
  fs.symlinkSync(guard, utils)
  await assert.rejects(plan(), /fx-autoconfig/)
  fs.unlinkSync(utils)
  fs.renameSync(saved, utils)
  fs.chmodSync(env.HOME, 0o755)
  await assert.rejects(plan(), /전용 경로/)
  fs.chmodSync(env.HOME, 0o700)
  const manifest = path.join(env.HOME, '../project.json')
  const good = JSON.parse(fs.readFileSync(manifest))
  for (const ports of [[39218, 49832], [44234, 44234], [40000, 39219], [42001, '43002']]) {
    fs.writeFileSync(manifest, JSON.stringify({ ...good, ports }))
    await assert.rejects(plan('--t3-config'), /포트/)
  }
  fs.writeFileSync(manifest, JSON.stringify(good))
  fs.writeFileSync(path.join(utils, LOADER_UTILITY_FILES[0]), 'changed')
  await assert.rejects(plan('--t3-config'), /fx-autoconfig/)
  assert.deepEqual(fs.readdirSync(guard), ['keep'])
})

local('전용 포트에 다른 서버가 있으면 재사용하거나 종료하지 않는다', async t => {
  const { plan, prepare } = fixture(t)
  await prepare()
  const { env } = await plan()
  const methods = []
  const server = http.createServer((req, res) => {
    methods.push(req.method + ' ' + req.url)
    res.end(JSON.stringify({ ok: true, port: Number(env.EGDESK_BRIDGE_PORT), ontology: { profileId: '0'.repeat(64) } }))
  })
  t.after(() => server.close())
  await new Promise((resolve, reject) => server.once('error', reject).listen(Number(env.EGDESK_BRIDGE_PORT), '127.0.0.1', resolve))
  await assert.rejects(plan(), { code: 'BRIDGE_PROFILE_MISMATCH' })
  await assert.rejects(plan('--t3-config'), { code: 'BRIDGE_PROFILE_MISMATCH' })
  assert.deepEqual(methods, ['GET /health', 'GET /health'])
  assert.ok(server.listening)
})

local('같은 프로필의 옛 판 교체는 일반 실행기에 맡기고 설정 출력은 거절한다', async t => {
  const { plan, prepare } = fixture(t)
  const { profileId, endpoint } = await prepare()
  const port = Number(new URL(endpoint).port)
  const server = http.createServer((_req, res) => res.end(JSON.stringify({
    ok: true, port, bridge: { buildHash: '0'.repeat(64) }, ontology: { profileId, sqlite: inspectSqliteRuntime() },
  })))
  t.after(() => server.close())
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  await assert.rejects(plan('--t3-desk'), { code: 'BRIDGE_BUILD_MISMATCH' })
  assert.equal(path.basename((await plan()).launch), 'run-firefox-mcp-target.sh')
  assert.ok(server.listening)
})

local('다른 폴더의 고정판에서 도는 MCP는 전용 책상을 연 작업 사본의 판과 견준다', async t => {
  const { prepare, home } = fixture(t)
  await prepare()
  // 전용 책상을 연 작업 사본이다. MCP를 돌리는 이 폴더와 서버 코드가 다르다.
  const source = path.join(home, 'checkout')
  const entry = path.join(source, 'apps/firefox-ui-demo/helper/codex-bridge-server.mjs')
  fs.mkdirSync(path.dirname(entry), { recursive: true })
  fs.writeFileSync(entry, '// first\n')
  const projects = path.join(home, '.egdesk-projects')
  const key = createHash('sha256').update(source).digest('hex').slice(0, 20)
  const root = path.join(projects, key)
  fs.renameSync(path.join(projects, fs.readdirSync(projects)[0]), root)
  const manifest = path.join(root, 'project.json')
  const saved = { ...JSON.parse(fs.readFileSync(manifest)), key }
  fs.writeFileSync(manifest, JSON.stringify(saved))
  const [profilePath, dataDir] = ['profile', 'data'].map(name => path.join(root, name))
  fs.rmSync(path.join(profilePath, 'chrome/resources'), { recursive: true })
  const { profileId } = prepareOntologyProfileBinding({ profilePath, dataDir })
  const [port] = saved.ports
  const buildHash = computeBridgeBuildHash({ entry })
  const server = http.createServer((_req, res) => res.end(JSON.stringify({
    ok: true, port, bridge: { buildHash }, ontology: { profileId, sqlite: inspectSqliteRuntime() },
  })))
  t.after(() => server.close())
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve))
  const probe = () => probeProjectDesk({ HOME: home, EGDESK_DATA_DIR: dataDir, EGDESK_PROJECT_DESK: profileId,
    EGDESK_PROJECT_DESK_ROOT: source }, 'http://127.0.0.1:' + port)
  assert.equal(await probe(), 'compatible')
  fs.writeFileSync(entry, '// changed after the desk opened\n')
  await assert.rejects(probe(), { code: 'BRIDGE_BUILD_MISMATCH' })
})

local('전용 MCP는 빈 호출로 창을 열지 않고 연결 중에 포트 주인이 바뀌어도 카드를 보내지 않는다', async t => {
  const { plan, prepare, home } = fixture(t)
  await prepare()
  const { server: config } = await plan('--t3-desk')
  const input = new PassThrough()
  const output = new PassThrough()
  t.after(() => { input.end(); output.end() })
  const env = { ...config.env, HOME: home }
  const { server } = startEgdeskStdioMcp({ env, input, output })
  const list = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  assert.equal(list.result.tools.length, 1)
  assert.match(list.result.tools[0].description, /전용 책상/)
  const run = async args => JSON.parse((await server.callTool('egdesk', args)).content[0].text)
  const { context, sessionToken } = await run({})
  assert.equal(context.projectDesk, 'absent')
  assert.equal(context.ontologyMapReady, false)
  assert.match(context.note, /run-egdesk-project/)
  const log = []
  const other = http.createServer((req, res) => {
    log.push(req.method + ' ' + req.url)
    res.end(JSON.stringify({ ok: true, port: other.address().port, ontology: { profileId: '0'.repeat(64) } }))
  })
  t.after(() => other.close())
  await new Promise((resolve, reject) => other.once('error', reject).listen(Number(new URL(config.env.EGDESK_BRIDGE_URL).port), '127.0.0.1', resolve))
  const open = { action: 'desk_arrange', args: { openCards: [{ kind: 'memo', text: 'local only' }] } }
  assert.equal((await run(open)).error.code, 'SESSION_TOKEN_REQUIRED')
  assert.deepEqual(log, [])
  assert.equal((await run({ ...open, sessionToken })).error.code, 'PROJECT_DESK_UNAVAILABLE')
  assert.equal((await run({})).context.projectDesk, 'mismatch')
  assert.deepEqual(log, ['GET /health', 'GET /health'])
  env.EGDESK_PROJECT_DESK = ''
  assert.equal((await run({})).context.projectDesk, 'mismatch')
  assert.equal(log.length, 2)
  assert.ok(other.listening)
})
