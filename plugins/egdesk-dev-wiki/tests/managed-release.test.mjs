import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { REPO_ROOT, fakeSecrets, mcpClient } from './helpers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { readConversation } from '../src/conversation.mjs'
import { askDecision } from '../src/bridge-client.mjs'
import { t3Entries } from '../src/install/release.mjs'

const exec = promisify(execFile)
const plugin = 'plugins/egdesk-dev-wiki'
const bin = plugin + '/bin/egdesk-dev-wiki'
const cli = path.join(REPO_ROOT, bin + '.mjs')
const helper = 'apps/firefox-ui-demo/helper/egdesk-managed-bridge.mjs'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
}

function world(t, name) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-F-')))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const home = path.join(temp, '테스트 집')
  fs.mkdirSync(home, { mode: 0o700 })
  const root = path.join(temp, name)
  const data = path.join(temp, 'runtime')
  const env = { HOME: home, USERPROFILE: home, TMPDIR: temp, PATH: '/usr/bin:/bin', EGDESK_DATA_DIR: data, EGDESK_DEV_WIKI_DECISION: 'off', LANG: 'en_US.UTF-8' }
  const base = path.join(home, '.local/share/egdesk-dev-wiki')
  return { temp, root, home, env, base, data, wrapper: path.join(base, 'bin/egdesk-dev-wiki') }
}
function command(world, args, overrides = {}) {
  return spawnSync(process.execPath, ['--no-warnings', cli, ...args], { cwd: world.root, env: world.env, timeout: 45_000, encoding: 'utf8', ...overrides })
}
function result(done) {
  assert.equal(done.status, 0, done.stderr || String(done.error))
  return readResult(done.stdout)
}
const readResult = text => JSON.parse(text)
function managed(world, action, ...args) { return result(command(world, ['release', action, ...args])) }
function git(world, ...args) {
  const child = spawnSync('/usr/bin/git', args, { cwd: world.root, env: world.env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(child.status, 0, child.stderr)
  return child.stdout.trim()
}
function checkout(world) {
  fs.mkdirSync(world.root)
  git(world, 'clone', '--shared', '--no-checkout', REPO_ROOT, '.')
  git(world, 'checkout', '--detach')
}
function hook(world, file, engine, event, payload, opts = {}) {
  const site = read(file)
  const provider = engine === 'antigravity' ? site['egdesk-dev-wiki'] : site.hooks
  const group = provider[event].findLast(item => (item.hooks ?? [item]).some(entry => entry.command.includes('egdesk-dev-wiki')))
  const item = (group.hooks ?? [group])[0]
  const env = { ...world.env, ...(engine === 'claude' && { CLAUDE_PROJECT_DIR: world.root }), ...(opts.env ?? {}) }
  const agy = engine === 'antigravity'
  const input = agy ? { cwd: world.root, hookEventName: event, conversationId: 'agy-field', ...payload }
    : { cwd: world.root, session_id: engine + '-field', source: 'startup', hook_event_name: event, ...payload }
  const child = spawnSync('/bin/sh', ['-c', item.command], { input: JSON.stringify(input), encoding: 'utf8', cwd: world.root, env, timeout: 9800 })
  assert.equal(child.status, 0, String(child.error))
  assert.equal(child.stderr, '')
  if (!child.stdout) return ''
  const out = readResult(child.stdout)
  return agy ? out.injectSteps?.[0]?.systemMessage?.systemMessage : out.hookSpecificOutput?.additionalContext
}
function freePort() {
  return new Promise(resolve => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}
async function eventually(fn, timeout = 12_000) {
  const until = Date.now() + timeout
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() >= until) throw new Error('Timed out waiting for the isolated bridge')
    await sleep(120)
  }
}
async function health(origin) {
  try { return await fetch(origin + '/health', { signal: AbortSignal.timeout(400) }).then(r => r.json()) }
  catch { return null }
}

test('전용 책상의 원래 작업 사본과 데이터 폴더가 같은 경우에만 경로를 유지하거나 복구한다', t => {
  const w = world(t, '작업 사본')
  fs.mkdirSync(w.root)
  const key = createHash('sha256').update(w.root).digest('hex').slice(0, 20)
  const env = { EGDESK_AGENT: 't3-code', EGDESK_PROJECT_DESK_ROOT: w.temp,
    EGDESK_DATA_DIR: path.join(w.home, '.egdesk-projects', key, 'data'),
    EGDESK_PROJECT_DESK: 'd'.repeat(64), EGDESK_BRIDGE_URL: 'http://127.0.0.1:5678' }
  const old = { command: w.wrapper, args: ['desk'], env, enabled: true }
  const source = { servers: { 'egdesk-project': old } }
  const plan = selected => t3Entries(w.base, w.temp, source, {}, selected)
  assert.throws(() => plan(), /전용 책상/)
  assert.throws(() => plan(w.temp), /전용 책상/)
  assert.throws(() => t3Entries(w.base, w.temp, { servers: { egdesk: old } }), /전용 책상/,
    'the two-server --t3-config form also has a private desk')
  const plain = { ...old, env: { EGDESK_AGENT: 't3-code' } }
  assert.deepEqual(t3Entries(w.base, w.temp, { servers: { egdesk: plain } }, {}, w.root), { updates: [], undo: [] })
  const result = plan(w.root)
  assert.deepEqual(result.undo, [{ name: 'egdesk-project', server: old }])
  assert.deepEqual(result.updates[0].server.env, { ...env, EGDESK_PROJECT_DESK_ROOT: w.root })
  source.servers['egdesk-project'] = result.updates[0].server
  assert.deepEqual(plan(), { updates: [], undo: [] })
})

test('실제 세 엔진의 훅과 MCP를 같은 고정판에 놓고 전환·복구한다', { timeout: 150_000 }, async t => {
  const w = world(t, '현재 책상')
  checkout(w)
  const original = git(w, 'rev-parse', 'HEAD')
  const preview = managed(w, 'install', '--ref', original)
  assert.equal(preview.applied, false)
  assert.equal(fs.existsSync(w.base), false)
  assert.equal(managed(w, 'install', '--ref', original, '--apply').checked.length, 6)
  // 목차와 원문은 놓을 때 읽어 둔다. 미루면 바꾼 뒤 처음 여는 대화의 시작 훅이 떠안다가 시한에 끊겨 글을 통째로 잃는다.
  assert.ok(fs.existsSync(storagePaths(w.env).mainPath))
  const pinnedClaude = path.join(w.base, 'interface/hooks.json')
  const synchronous = read(pinnedClaude)
  for (const groups of Object.values(synchronous.hooks)) {
    for (const group of groups) group.hooks = group.hooks.filter(item => !item.asyncRewake)
  }
  write(pinnedClaude, synchronous)
  const oldHook = { type: 'command', command: '"/obsolete/tmp/card/plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki" hook SessionStart', timeout: 10 }
  const theirHook = { type: 'command', command: '/usr/bin/true', timeout: 2 }
  const codex = path.join(w.root, '.codex/hooks.json')
  const claude = path.join(w.home, '.claude/settings.json')
  const agy = path.join(w.home, '.t3/userdata/providers/antigravity/profile/config/hooks.json')
  const defs = { codex, claude, antigravity: agy }
  write(codex, { hooks: { SessionStart: [{ hooks: [theirHook, oldHook] }] }, custom: true })
  write(claude, { hooks: { SessionStart: [{ hooks: [theirHook] }] }, enabledPlugins: { 'egdesk-dev-wiki@egdesk-dev': true, 'other@work': true },
    extraKnownMarketplaces: { 'egdesk-dev': { source: { source: 'directory', path: '/obsolete/tmp/card' } } } })
  write(agy, { other: { enabled: true }, 'egdesk-dev-wiki': { SessionStart: [oldHook] } })
  const before = Object.fromEntries(Object.entries(defs).map(([name, file]) => [name, fs.readFileSync(file)]))
  const setup = ['--claude-hooks', claude, '--antigravity-hooks', agy]
  const changes = managed(w, 'configure', ...setup)
  assert.ok(changes.codexReview > 0)
  assert.deepEqual(fs.readFileSync(codex), before.codex)
  const installed = managed(w, 'configure', ...setup, '--apply')
  const bytes = Object.fromEntries(Object.entries(defs).map(([name, file]) => [name, fs.readFileSync(file)]))
  assert.equal(managed(w, 'configure', ...setup).files.length, 0)
  assert.deepEqual(read(codex).hooks.SessionStart[0].hooks, [theirHook])
  assert.equal(read(claude).enabledPlugins['other@work'], true)
  assert.equal(read(claude).enabledPlugins['egdesk-dev-wiki@egdesk-dev'], false)
  // 다른 작업 폴더의 Claude는 이 자리에서 플러그인을 읽는다. 목록과 거기 적힌 폴더가 판 안에 있어야 한다.
  const market = read(claude).extraKnownMarketplaces['egdesk-dev'].source.path
  for (const item of read(path.join(market, '.claude-plugin/marketplace.json')).plugins) {
    assert.ok(fs.existsSync(path.join(market, item.source, '.claude-plugin/plugin.json')), item.name)
  }
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    const wake = read(claude).hooks[event].at(-1).hooks.find(item => item.asyncRewake)
    assert.equal(wake?.command, `exec "${w.wrapper}" hook-team-wake ${event}`)
  }
  assert.deepEqual(read(agy).other, { enabled: true })
  const matcher = new RegExp('^(?:' + read(codex).hooks.PreToolUse.at(-1).matcher + ')$')
  assert.ok(['apply_patch', 'functions.exec', 'AskUserQuestion', 'update_plan', 'mcp__t3_code_direct__delegate_task', 'mcp__t3_code__create_threads', 'mcp__t3_code__t3_thread_launch', 'mcp__t3_code__tool_call'].every(name => matcher.test(name)))
  assert.equal(matcher.test('mcp__google_drive__search'), false)
  for (const [provider, file] of Object.entries(defs)) assert.match(hook(w, file, provider, 'SessionStart', {}), /활성 구현 경로/)

  const input = path.join(w.temp, 't3.json')
  const older = { command: path.join(w.root, bin), args: ['desk'], env: {
    EGDESK_NODE: process.execPath, EGDESK_BRIDGE_URL: 'http://127.0.0.1:5561', EGDESK_PROJECT_DESK: 'd'.repeat(64),
  } }
  write(input, { servers: { 'egdesk-dev-wiki': { command: '/obsolete/tmp/card/bin/egdesk-dev-wiki', args: ['mcp'] },
    'egdesk-project': older, other: { command: 'other' } } })
  assert.equal(managed(w, 'doctor', '--t3-snapshot', input).providers.t3, 'stale')
  const plan = managed(w, 't3', '--from', input)
  assert.deepEqual(plan.updates.map(item => item.name), ['egdesk-dev-wiki', 'egdesk-project'])
  assert.deepEqual(plan.undo.at(-1).server, older)
  assert.equal(plan.updates.at(-1).server.env.EGDESK_PROJECT_DESK_ROOT, w.root)
  const mismatch = structuredClone(plan.updates.at(-1).server)
  mismatch.env.EGDESK_DATA_DIR = path.join(w.home, '.egdesk-projects', '0'.repeat(20), 'data')
  write(input, { servers: { 'egdesk-project': mismatch } })
  assert.equal(managed(w, 'doctor', '--t3-snapshot', input).providers.t3, 'stale')
  write(input, { servers: Object.fromEntries(plan.updates.map(({ name, server }) => [name, server])) })
  managed(w, 't3', '--from', input, '--record')
  assert.deepEqual(managed(w, 'doctor').providers, { codex: 'ok', claude: 'ok', antigravity: 'ok', t3: 'ok' })

  const client = mcpClient(t, { env: w.env, cwd: w.root, command: w.wrapper, args: ['mcp'] })
  assert.equal((await client.call('wiki_sync', { cwd: w.root })).data.serverCode.loaded, original)
  // Keep the same stdio connection across activation and rollback. Explicitly
  // bind a private fixture port. An invalid port can select the default Desk.
  const fixture = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(req.url === '/v1/desk/inspect'
      ? { ok: true, live: true, cards: [{ id: 'release-test-only', kind: 'memo', inView: true }] }
      : { ok: true }))
  })
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve))
  t.after(() => { fixture.closeAllConnections(); fixture.close() })
  const env = { ...w.env, EGDESK_BRIDGE_URL: 'http://127.0.0.1:' + fixture.address().port }
  const startDesk = () => mcpClient(t, { env, cwd: w.root, command: w.wrapper, args: ['desk'] })
  const desk = startDesk()
  const first = (await desk.call('egdesk')).data
  assert.deepEqual(first.serverCode, { status: 'unchanged', loaded: original })
  const inspect = () => desk.call('egdesk', { action: 'desk_inspect', args: {}, sessionToken: first.sessionToken })

  fs.appendFileSync(path.join(w.root, plugin, 'README.md'), '\n')
  git(w, '-c', 'user.email=fixture', '-c', 'user.name=Test fixture', 'commit', '-am', 'Next test release')
  const next = git(w, 'rev-parse', 'HEAD')
  managed(w, 'stage', '--ref', next, '--apply')
  assert.deepEqual((await desk.call('egdesk')).data.serverCode, first.serverCode, 'staging does not change a running desk')
  assert.match(hook(w, codex, 'codex', 'UserPromptSubmit', { prompt: '사이드 독의 값은 어디에 있습니까' }), /새 판을 준비/)
  assert.doesNotMatch(hook(w, codex, 'codex', 'UserPromptSubmit', { prompt: '다른 질문입니다' }), /새 판을 준비/)
  managed(w, 'update', '--apply')
  assert.equal((await client.call('wiki_sync', { cwd: w.root })).data.serverCode.reconnectRequired, true)
  const oldReply = await inspect()
  assert.equal(oldReply.isError, false)
  assert.deepEqual(oldReply.data.cards.map(card => card.id), ['release-test-only'])
  const changed = oldReply.data.serverCode
  assert.equal(changed.status, 'changed')
  assert.equal(changed.loaded, original)
  assert.equal(changed.commit, next)
  assert.equal(changed.reconnectRequired, true)
  assert.match(changed.note, /다시 연결/)
  assert.ok(!JSON.stringify(changed).includes(w.home))
  const oldGuidance = (await desk.call('egdesk')).data
  assert.deepEqual(oldGuidance.serverCode, changed)
  assert.equal(oldGuidance.sessionToken, first.sessionToken)
  assert.equal(oldGuidance.context.screenEvidence.image, false)
  const newer = startDesk()
  assert.deepEqual((await newer.call('egdesk')).data.serverCode, { status: 'unchanged', loaded: next })
  assert.match(hook(w, codex, 'codex', 'UserPromptSubmit', { prompt: '다른 질문입니다' }), /개발 위키의 판이 바뀌었어요\. 열린 MCP 연결은/)
  assert.equal(managed(w, 'doctor').commit, next)
  for (const [provider, file] of Object.entries(defs)) assert.deepEqual(fs.readFileSync(file), bytes[provider])

  const dataDir = path.join(w.temp, '보관본')
  managed(w, 'backup', '--to', dataDir, '--apply')
  const restored = path.join(w.temp, '되살린 자료')
  assert.equal(managed(w, 'restore-data', '--from', dataDir, '--to', restored).restored, false)
  assert.equal(fs.existsSync(restored), false)
  assert.equal(managed(w, 'restore-data', '--from', dataDir, '--to', restored, '--apply').restored, true)
  const copy = result(command(w, ['doctor', '--json'], { env: { ...w.env, EGDESK_DATA_DIR: restored } }))
  assert.ok(copy.wiki.pages > 0)
  assert.equal(copy.wiki.main, 'ok')

  const supervisor = path.join(w.root, plugin, 'bin/managed-hook.mjs')
  fs.writeFileSync(supervisor, 'process.exit(11)\n')
  git(w, '-c', 'user.email=fixture', '-c', 'user.name=Test fixture', 'commit', '-am', 'Broken release')
  const failed = command(w, ['release', 'update', '--ref', 'HEAD', '--apply'])
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, /세션 시작 훅/)
  assert.equal(managed(w, 'doctor').commit, next)
  git(w, 'checkout', '--detach', next)
  managed(w, 'rollback', '--apply')
  assert.equal(managed(w, 'doctor').commit, original)
  assert.equal((await client.call('wiki_sync', { cwd: w.root })).data.serverCode.reconnectRequired, undefined)
  assert.deepEqual((await desk.call('egdesk')).data.serverCode, first.serverCode)
  assert.equal((await inspect()).data.serverCode, undefined)
  assert.equal((await newer.call('egdesk')).data.serverCode.commit, original)

  await t.test('서버가 꺼져도, 잠김·손상·쓰기 부족에서도 훅이 대화를 막지 않는다', async () => {
    assert.match(hook(w, codex, 'codex', 'SessionStart', {}, { env: { EGDESK_BRIDGE_PORT: '1' } }), /활성 구현 경로/)
    const paths = storagePaths(w.env)
    const lock = new DatabaseSync(paths.indexPath)
    lock.exec('BEGIN IMMEDIATE')
    try {
      for (const [provider, file] of Object.entries(defs)) {
        const start = performance.now()
        const payload = provider === 'antigravity'
          ? { toolCall: { name: 'read_file', args: { Path: 'AGENTS.md' } } }
          : { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: AGENTS.md\n*** End Patch' } }
        hook(w, file, provider, 'PreToolUse', payload)
        assert.ok(performance.now() - start < 4900)
      }
    } finally { lock.close() }
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(paths.indexPath + suffix, { force: true })
    fs.writeFileSync(paths.indexPath, 'not SQLite', { mode: 0o600 })
    for (const [provider, file] of Object.entries(defs)) hook(w, file, provider, 'SessionStart', {})
    const request = JSON.stringify({ cwd: w.root, source: 'startup', session_id: 'limited' })
    const beforeWrite = spawnSync('/bin/sh', ['-c', 'ulimit -f 1; exec "$1" hook SessionStart', 'sh', w.wrapper], {
      env: { ...w.env, EGDESK_DATA_DIR: path.join(w.temp, 'limited-data') }, cwd: w.root, input: request, encoding: 'utf8', timeout: 9800,
    })
    assert.deepEqual([beforeWrite.status, beforeWrite.stderr], [0, ''])
  })

  const saved = installed.backup
  const edited = read(claude)
  edited.otherNewSetting = true
  edited.hooks.PreToolUse.push({ hooks: [theirHook] })
  write(claude, edited)
  assert.equal(managed(w, 'restore-config', '--id', saved).restored, false)
  assert.equal(managed(w, 'restore-config', '--id', saved, '--apply').restored, true)
  for (const provider of ['codex', 'antigravity']) assert.deepEqual(fs.readFileSync(defs[provider]), before[provider])
  const oldClaude = readResult(before.claude)
  oldClaude.otherNewSetting = true
  oldClaude.hooks.PreToolUse = [{ hooks: [theirHook] }]
  assert.deepEqual(read(claude), oldClaude)
})

test('위키 접근 정책과 따로 지정한 온톨로지를 새 자리에서 되살린다', t => {
  const w = world(t, '보관 시험')
  fs.mkdirSync(w.root)
  openDevWikiStore({ env: w.env }).close()
  const profile = 'f'.repeat(64)
  w.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR = path.join(w.temp, '기존 프로필')
  w.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = profile
  const original = path.join(w.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, profile)
  fs.mkdirSync(original, { recursive: true, mode: 0o700 })
  const dbPath = path.join(original, 'ontology.sqlite')
  const ontology = openOntologyStore({ dbPath })
  const graph = read(path.join(REPO_ROOT, 'apps/firefox-ui-demo/overlay/resources/ontology/graph.json'))
  ontology.importGraph(graph)
  ontology.close()
  const acl = storagePaths(w.env).aclPath
  write(acl, { version: 1, policy: 'local' })
  const saved = path.join(w.temp, '보관')
  const restored = path.join(w.temp, '복구')
  assert.deepEqual(managed(w, 'backup', '--to', saved, '--with-ontology', '--apply').files.map(item => item.kind), ['wiki', 'index', 'acl', 'ontology'])
  const copy = managed(w, 'restore-data', '--from', saved, '--to', restored, '--apply')
  assert.equal(copy.profile, profile)
  assert.equal(fs.readFileSync(path.join(restored, 'agent-wiki/acl-policy.json'), 'utf8'), fs.readFileSync(acl, 'utf8'))
  const db = new DatabaseSync(path.join(copy.ontologyDir, profile, 'ontology.sqlite'), { readOnly: true })
  try { assert.ok(db.prepare('SELECT count(*) AS total FROM ontology_concepts').get().total > 0) }
  finally { db.close() }
  assert.equal(command(w, ['release', 'restore-data', '--from', saved, '--to', restored, '--apply']).status, 1)
})

test('멈춘 모델은 기한 안에 비키고 비밀은 중계에 보내지 않는다', { timeout: 10_000 }, async t => {
  const seen = []
  const server = http.createServer((req, _res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => seen.push(JSON.parse(Buffer.concat(chunks))))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const env = { EGDESK_BRIDGE_PORT: String(server.address().port) }
  const secret = fakeSecrets().koreanPassword
  const input = { v: 1, stage: 'catalog', timeoutMs: 15, latestMessage: '책상 설정을 살펴 주세요', previousAnswer: secret,
    earlierMessages: [secret, '살려 둘 앞 메시지'] }
  assert.equal(readConversation({ prompt: '가'.repeat(9000) + '\n' + secret + '\n' + '나'.repeat(9000) }).externalBlocked, true)
  assert.deepEqual(await askDecision(env, { ...input, latestMessage: secret }, { timeoutMs: 15 }), { ok: false, code: 'secret_blocked', dispatched: false })
  assert.equal(seen.length, 0)
  assert.equal((await askDecision(env, input, { timeoutMs: 15 })).code, 'timeout')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].previousAnswer, '')
  assert.deepEqual(seen[0].earlierMessages, ['살려 둘 앞 메시지'])
})

test('T3가 보조 브리지를 한 번 띄우고 앱이 포트를 돌려받는다', { timeout: 75_000 }, async t => {
  const w = world(t, '브리지 작업 폴더')
  checkout(w)
  fs.mkdirSync(w.data, { mode: 0o700 })
  const port = await freePort()
  const origin = 'http://127.0.0.1:' + port
  const installed = managed(w, 'install', '--apply')
  const helperPath = path.join(installed.target, helper)
  const worker = path.join(w.base, 'bridge/worker.json')
  managed(w, 'bridge', '--port', String(port), '--data-dir', w.data, '--apply')
  assert.equal(await health(origin), null)
  const tool = [mcpClient(t, { env: w.env, cwd: w.root, command: w.wrapper, args: ['desk'] }),
    mcpClient(t, { env: w.env, cwd: w.root, command: w.wrapper, args: ['desk'] })]
  await Promise.all(tool.map(client => client.request('initialize', { protocolVersion: '2025-06-18' })))
  const cleanUp = () => exec(process.execPath, [helperPath, 'yield'],
    { env: { ...w.env, EGDESK_BRIDGE_PORT: String(port) }, timeout: 33_000 })
  t.after(() => cleanUp().catch(() => {}))
  const online = await eventually(() => health(origin))
  assert.equal(read(worker).pid, online.process.pid)
  assert.ok(online.bridge.buildHash)
  // Without a window the engines stay closed. An EG-Desk window opens them, and is let go when the app takes the port.
  assert.notEqual(online.native.installed, false)
  const view = { closed: false }
  http.get(origin + '/events?chatProtocol=2', { agent: false }, res => { res.on('error', () => {}); res.resume(); res.once('close', () => { view.closed = true }) }).on('error', () => {})
  const looked = await eventually(async () => { const now = await health(origin); return now?.process.screens === 1 && now })
  assert.equal(looked.native.installed, false, 'Codex was looked for, and is not on this computer of the test')
  // The bridge must finish an HTTP request already admitted while the app is opening.
  const requestBody = JSON.stringify({ v: 1, stage: 'catalog', latestMessage: '책상 설정', pages: [{ id: 'rule/one', text: '규칙' }], timeoutMs: 100 })
  const request = http.request(origin + '/v1/decision/select', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(requestBody) } })
  const reply = new Promise((resolve, reject) => {
    request.once('error', reject)
    request.once('response', response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', text => { body += text })
      response.on('end', () => resolve(JSON.parse(body)))
    })
  })
  request.write(requestBody.slice(0, 8))
  await sleep(180)
  const yielded = cleanUp()
  await sleep(650)
  assert.equal(fs.existsSync(worker), true)
  assert.equal(view.closed, true)
  request.end(requestBody.slice(8))
  assert.equal((await reply).dispatched, false)
  await yielded
  assert.equal(await health(origin), null)
  assert.equal(fs.existsSync(worker), false)
  const app = http.createServer((_req, res) => res.end(JSON.stringify({ app: true })))
  await new Promise(resolve => app.listen(port, '127.0.0.1', resolve))
  try {
    await Promise.all(tool.map(client => client.request('tools/list')))
    assert.deepEqual(await health(origin), { app: true })
    assert.equal(fs.existsSync(worker), false)
  } finally { await new Promise(resolve => app.close(resolve)) }
})
