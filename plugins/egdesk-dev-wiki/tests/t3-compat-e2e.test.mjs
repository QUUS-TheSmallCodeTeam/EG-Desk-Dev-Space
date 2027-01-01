// 처음부터 끝까지 시험. 빈칸과 한글이 든 저장소에 플러그인을 통째로 옮겨 놓고, 등록 파일에 적힌 명령 그대로 하위 프로세스를 띄운다.
// 실제 모델, 실제 홈 폴더, 실제 앱 데이터, 실제 브리지는 쓰지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { loadCatalog } from '../src/indexer.mjs'
import { APP_DIR, HELPER_DIR, PLUGIN_ROOT, REPO_ROOT, fakeSecrets, bytesContain, fixtureRepo, git, installed, mcpClient, withoutBridge } from './helpers.mjs'

const CSS = `${APP_DIR}/overlay/CSS/eg-desk-surface.uc.css`
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'))

/** 훅 등록 파일에 적힌 명령을 엔진처럼 셸로 돌린다. */
function engine(file, plugin, env, cwd) {
  const { hooks } = readJson(plugin, 'hooks', file)
  return (event, input = {}) => {
    const [group] = hooks[event]
    const subject = { SessionStart: input.source, PreToolUse: input.tool_name, PostToolUse: input.tool_name }[event]
    if (group.matcher && !new RegExp(`^(?:${group.matcher})$`).test(subject)) return null
    const done = spawnSync('/bin/sh', ['-c', group.hooks[0].command], { cwd, env: { ...env, CLAUDE_PLUGIN_ROOT: plugin }, input: JSON.stringify({ cwd, hook_event_name: event, ...input }), encoding: 'utf8', timeout: group.hooks[0].timeout * 1000 })
    assert.deepEqual([done.status, done.stderr], [0, ''], event)
    return done.stdout ? JSON.parse(done.stdout).hookSpecificOutput.additionalContext : ''
  }
}

test('등록 파일들은 이름과 판이 같고, 가리키는 파일이 모두 있으며, 다른 플러그인 항목은 그대로다', () => {
  const claude = readJson(PLUGIN_ROOT, '.claude-plugin/plugin.json')
  const codex = readJson(PLUGIN_ROOT, '.codex-plugin/plugin.json')
  const market = readJson(REPO_ROOT, '.claude-plugin/marketplace.json')
  const entry = market.plugins.find(plugin => plugin.name === 'egdesk-dev-wiki')
  assert.deepEqual([claude.name, codex.name], ['egdesk-dev-wiki', 'egdesk-dev-wiki'])
  assert.deepEqual([codex.version, entry.version], [claude.version, claude.version])
  assert.equal(fs.realpathSync(path.join(REPO_ROOT, entry.source)), fs.realpathSync(PLUGIN_ROOT))
  assert.ok(market.plugins.some(plugin => plugin.name === 'code-map'))
  for (const key of ['skills', 'mcpServers', 'hooks']) {
    assert.ok(codex[key].startsWith('./'), key)
    assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, codex[key])), key)
  }
})

test('한 세션이 끝까지 흐른다: Claude가 읽고 기록한 바로잡음을 Codex와 Antigravity가 보고, 본체 앱도 읽고, 닫으면 사라진다', async t => {
  let bridgeHits = 0
  const bridge = http.createServer((req, res) => { bridgeHits += 1; res.end('{}') })
  await new Promise(resolve => bridge.listen(0, '127.0.0.1', resolve))
  t.after(() => bridge.close())
  const { env: base, root, plugin, addWorktree } = installed()
  const env = { ...base, EGDESK_BRIDGE_URL: `http://127.0.0.1:${bridge.address().port}` }
  const tree = addWorktree('작업 나무')

  // Claude Code: 플러그인의 훅과 .mcp.json
  const claude = engine('hooks.json', plugin, env, tree)
  const main = { session_id: 'claude-1' }
  assert.ok(claude('SessionStart', { ...main, source: 'startup' }).includes('활성 구현 경로'))
  assert.ok(claude('UserPromptSubmit', { ...main, prompt: '사이드 독에 카드를 고정하면 크기가 이상해' }).includes('protocol/side-space'))
  assert.equal(claude('UserPromptSubmit', { ...main, prompt: '고마워' }), '')
  assert.ok(claude('PreToolUse', { ...main, tool_name: 'Read', tool_input: { file_path: path.join(tree, CSS) } }).includes('L1..L17856'))
  const { command, args } = readJson(plugin, '.mcp.json').mcpServers['egdesk-dev-wiki']
  const fill = text => text.replaceAll('${CLAUDE_PLUGIN_ROOT}', plugin)
  const claudeMcp = mcpClient(t, { env: { ...env, CLAUDE_PROJECT_DIR: tree }, cwd: tree, command: fill(command), args: args.map(fill) })
  const { result: hello } = await claudeMcp.request('initialize', { protocolVersion: '2025-06-18' })
  assert.deepEqual(hello.serverInfo, { name: 'egdesk-dev-wiki', version: readJson(plugin, '.claude-plugin/plugin.json').version })
  const saved = await claudeMcp.call('wiki_record_correction', {
    targetId: 'rule/surface-css', baseRev: 1, area: 'css', kind: 'rule', title: '동결 끝 줄 변경', readWhen: 'CSS를 고칠 때', note: '동결 끝 줄이 바뀐다', why: '구역을 새로 열었다', evidence: { kind: 'said', quote: '줄을 옮기자' }, requestId: 'e2e-1',
  })
  assert.equal(saved.data.status, 'pending')
  const compact = claude('SessionStart', { ...main, source: 'compact' })
  assert.ok(compact.includes('활성 구현 경로') && compact.includes(saved.data.id))
  assert.ok(claude('PreToolUse', { ...main, tool_name: 'Edit', tool_input: { file_path: path.join(tree, CSS) } }).includes('동결 끝 줄이 바뀐다'))
  assert.equal(claude('PreToolUse', { ...main, tool_name: 'Agent', tool_input: { subagent_type: 'coder', prompt: '온톨로지 md를 고쳐라' } }), '')
  assert.ok(claude('SubagentStart', { ...main, agent_id: 'w1', agent_type: 'coder' }).includes('concept/ontology'))

  // Codex: 플러그인 폴더에서 뜨는 MCP와 apply_patch 훅
  const codexServer = readJson(plugin, '.codex-mcp.json').mcpServers['egdesk-dev-wiki']
  const codexMcp = mcpClient(t, { env, cwd: path.join(plugin, codexServer.cwd), command: path.resolve(plugin, codexServer.command), args: codexServer.args })
  assert.ok((await codexMcp.request('tools/list')).result.tools.every(tool => tool.inputSchema.required.includes('cwd')))
  assert.ok((await codexMcp.call('wiki_for_files', { cwd: root, paths: [CSS] })).data.text.includes('동결 끝 줄이 바뀐다'))
  const codex = engine('codex-hooks.json', plugin, env, root)
  assert.ok(codex('SessionStart', { session_id: 'codex-1', source: 'startup' }).includes('활성 구현 경로'))
  assert.ok(codex('PreToolUse', { session_id: 'codex-1', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${CSS}\n*** End Patch` } }).includes('동결 끝 줄이 바뀐다'))

  // Antigravity: 훅 없이, t3-mcp-config가 출력한 설정 그대로 띄운 MCP
  const wrapper = path.join(plugin, 'bin', 'egdesk-dev-wiki')
  const config = JSON.parse(execFileSync(wrapper, ['t3-mcp-config'], { cwd: tree, env, encoding: 'utf8' }))
  assert.deepEqual(Object.keys(config), ['name', 'server'])
  assert.deepEqual(Object.keys(config.server), ['command', 'args', 'env'])
  assert.ok(Object.values(config.server.env).every(value => typeof value === 'string'))
  const { EGDESK_NODE, ...bare } = env
  const antigravity = mcpClient(t, { env: { ...bare, PATH: '/usr/bin:/bin', ...config.server.env }, cwd: tree, command: config.server.command, args: config.server.args })
  assert.match((await antigravity.request('initialize', { protocolVersion: '2024-11-05' })).result.instructions, /wiki_bootstrap/)
  const boot = await antigravity.call('wiki_bootstrap', { topic: '온톨로지 md를 고치기', files: [CSS] })
  for (const id of ['rule/active-path', 'concept/ontology', 'rule/surface-css', saved.data.id]) assert.ok(boot.data.included.includes(id), id)

  // 본체: 앱이 쓰는 실제 런타임이 같은 데이터 폴더에서 이 글을 읽는다
  const { createAgentWikiRuntime } = await import(path.join(HELPER_DIR, 'agent-wiki-runtime.mjs'))
  const runtime = createAgentWikiRuntime({ dataDir: env.EGDESK_DATA_DIR })
  try {
    const listed = runtime.listIndex({ agentId: 'egdesk-dev-wiki', query: saved.data.id })
    assert.ok(listed.items.some(item => item.id === saved.data.id))
    assert.match(JSON.stringify(runtime.getStore('egdesk-dev-wiki').getPage(saved.data.id)), /동결 끝 줄이 바뀐다/)
    assert.equal((runtime.storeAgentIds?.() ?? []).some(id => id.includes('t3-index')), false, '보조 파일은 에이전트가 아니다')
  } finally { runtime.close?.() }

  // 사람이 닫으면 모든 쪽에서 사라진다
  const cli = (...rest) => execFileSync(wrapper, rest, { cwd: tree, env, encoding: 'utf8' })
  assert.match(cli('corrections'), new RegExp(saved.data.id))
  assert.match(cli('resolve', saved.data.id, 'applied'), /닫았어요/)
  assert.doesNotMatch(cli('corrections'), new RegExp(saved.data.id))
  assert.equal((await antigravity.call('wiki_for_files', { paths: [CSS] })).text.includes('동결 끝 줄이 바뀐다'), false)

  for (const mcp of [claudeMcp, codexMcp, antigravity]) assert.equal(await mcp.close(), 0)
  assert.equal(bridgeHits, 0, '달라고 하지 않으면 브리지를 부르지 않는다')
  assert.deepEqual([git(root, env, 'status', '--porcelain'), git(tree, env, 'status', '--porcelain')], ['', ''], '저장소에는 아무것도 남기지 않는다')
  assert.deepEqual(fs.readdirSync(env.HOME), [], '홈 폴더에는 아무것도 쓰지 않는다')
  assert.deepEqual(fs.readdirSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki')).filter(name => !/-(wal|shm)$/.test(name)).sort(), ['.egdesk-dev-wiki.t3-index.sqlite', 'egdesk-dev-wiki.sqlite'])
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, fakeSecrets().openai), false)
})

test('저장소 밖에 설치된 플러그인은 PATH의 Node가 맞지 않으면 조용히 쉬고, 저장소에서 doctor를 한 번 돌리면 그 Node로 돈다', () => {
  const { env, root, dir, plugin } = installed()
  const cached = path.join(dir, '엔진 캐시', 'egdesk-dev-wiki', '0.1.0')
  fs.cpSync(plugin, cached, { recursive: true })
  const badBin = path.join(dir, 'old-bin')
  fs.mkdirSync(badBin)
  fs.writeFileSync(path.join(badBin, 'node'), '#!/bin/sh\nexit 3\n', { mode: 0o755 })
  const { EGDESK_NODE, ...rest } = env
  const outside = engine('hooks.json', cached, { ...rest, PATH: `${badBin}:/usr/bin:/bin` }, root)
  const start = () => outside('SessionStart', { session_id: 'cached', source: 'startup' })
  assert.equal(start(), '')
  assert.match(execFileSync(path.join(plugin, 'bin/egdesk-dev-wiki'), ['doctor'], { cwd: root, env, encoding: 'utf8' }), /저장소 밖에 설치된 플러그인/)
  assert.ok(start().includes('활성 구현 경로'))
  const saved = path.join(env.EGDESK_DATA_DIR, 'agent-wiki', 'egdesk-dev-wiki.node')
  assert.equal(fs.readFileSync(saved, 'utf8'), `${EGDESK_NODE}\n`)
  assert.equal(fs.statSync(saved).mode & 0o777, 0o600)
  fs.writeFileSync(saved, 'node\n')
  assert.equal(start(), '', '절대 경로가 아니면 쓰지 않는다')
})

test('t3-mcp-config는 worktree에서 불러도 지워지지 않을 본 저장소의 래퍼를 가리키고, 읽기 전용으로도 낼 수 있다', () => {
  const { env, root, plugin, addWorktree } = installed()
  const tree = addWorktree('작업 나무')
  const run = (wrapper, ...args) => JSON.parse(execFileSync(wrapper, ['t3-mcp-config', ...args], { cwd: tree, env: withoutBridge(env), encoding: 'utf8' }))
  const fromTree = run(path.join(tree, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'))
  assert.deepEqual([fromTree.name, fromTree.server.command, fromTree.server.args], ['egdesk-dev-wiki', path.join(plugin, 'bin/egdesk-dev-wiki'), ['mcp']])
  const local = path.join(tree, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')
  const entries = JSON.parse(execFileSync(local, ['t3-mcp-config', '--this-checkout', '--with-desk', '--with-ontology'], {
    cwd: root, encoding: 'utf8', env: { ...withoutBridge(env), EGDESK_BRIDGE_PORT: '41238',
      EGDESK_DEV_WIKI_ONTOLOGY_DIR: tree, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'f'.repeat(64) },
  }))
  assert.deepEqual(entries.map(e => e.server.command), [local, local])
  assert.deepEqual(entries.map(e => e.server.env.EGDESK_BRIDGE_URL), Array(2).fill('http://127.0.0.1:41238'))
  assert.equal(entries[0].server.env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, tree)
  assert.equal(entries[0].server.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, 'f'.repeat(64))
  assert.equal(entries[1].server.env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE, undefined)
  assert.deepEqual(fromTree.server.env, { EGDESK_NODE: process.execPath })
  assert.equal(run(path.join(root, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki'), '--readonly').server.env.EGDESK_DEV_WIKI_READONLY, 'on')
})

test('t3-mcp-config --with-desk는 위키와 책상 MCP를 등록할 두 벌로 내고, 브리지 주소가 정해져 있으면 둘에 똑같이 적는다', () => {
  const { env, root, plugin } = installed()
  const wrapper = path.join(plugin, 'bin/egdesk-dev-wiki')
  const run = (extra, ...args) => spawnSync(wrapper, ['t3-mcp-config', ...args], { cwd: root, env: { ...withoutBridge(env), ...extra }, encoding: 'utf8' })
  const both = JSON.parse(run({}, '--with-desk', '--readonly').stdout)
  assert.deepEqual(both, [
    { name: 'egdesk-dev-wiki', server: { command: wrapper, args: ['mcp'], env: { EGDESK_NODE: process.execPath, EGDESK_DEV_WIKI_READONLY: 'on' } } },
    { name: 'egdesk', server: { command: wrapper, args: ['desk'], env: { EGDESK_NODE: process.execPath, EGDESK_AGENT: 't3-code' } } },
  ])
  for (const extra of [{ EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236/' }, { EGDESK_BRIDGE_PORT: '41236' }]) {
    const here = { ...extra, GEMINI_API_KEY: fakeSecrets().google }
    const out = run(here, '--with-desk').stdout
    assert.deepEqual(JSON.parse(out).map(({ server }) => server.env.EGDESK_BRIDGE_URL), ['http://127.0.0.1:41236', 'http://127.0.0.1:41236'])
    assert.equal(out.includes(here.GEMINI_API_KEY), false, '환경에 열쇠가 있어도 설정에 옮겨 적지 않는다')
    assert.equal(JSON.parse(run(here).stdout).server.env.EGDESK_BRIDGE_URL, 'http://127.0.0.1:41236')
  }
  const outside = run({ EGDESK_BRIDGE_URL: 'http://user:plain-word@127.0.0.1:41236' }, '--with-desk')
  assert.deepEqual([outside.status, outside.stdout], [1, ''])
  assert.match(outside.stderr, /이 컴퓨터 안의 주소/)
  assert.equal(outside.stderr.includes('plain-word'), false)
  // egdesk MCP가 받지 않을 주소는 설정으로 내지 않는다. 내면 T3 Code에 등록한 뒤에야 켜지지 않는 것을 알게 된다.
  for (const extra of [{ EGDESK_BRIDGE_URL: 'http://127.0.0.1:900' }, { EGDESK_BRIDGE_URL: 'http://127.0.0.1' }, { EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236/v1' }, { EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236/?a=1' }, { EGDESK_BRIDGE_PORT: '80' }, { EGDESK_BRIDGE_PORT: '70000' }, { EGDESK_BRIDGE_PORT: 'abc' }]) {
    for (const args of [['--with-desk'], []]) {
      const refused = run(extra, ...args)
      assert.deepEqual([refused.status, refused.stdout], [1, ''], JSON.stringify(extra))
      assert.match(refused.stderr, /1024에서 65535/)
    }
  }
})

test('desk 명령은 저장소의 egdesk MCP를 그대로 띄우고, 저장소 밖에 설치된 플러그인이면 까닭을 알린다', async t => {
  const { env, root, plugin, dir } = installed({ withDesk: true })
  const desk = mcpClient(t, { env: { ...env, EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236' }, cwd: root, command: path.join(plugin, 'bin/egdesk-dev-wiki'), args: ['desk'] })
  assert.equal((await desk.request('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'egdesk')
  assert.deepEqual((await desk.request('tools/list')).result.tools.map(tool => tool.name), ['egdesk'])
  assert.equal(await desk.close(), 0)
  // 입력이 열린 채로 끝내라는 신호를 받아도 정리하고 0으로 끝난다
  for (const [signal, extra] of [['SIGTERM', {}], ['SIGINT', {}], ['SIGTERM', { EGDESK_GRACEFUL_EXIT: 'on' }]]) {
    const told = mcpClient(t, { env: { ...env, ...extra, EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236' }, cwd: root, command: path.join(plugin, 'bin/egdesk-dev-wiki'), args: ['desk'] })
    await told.request('initialize', { protocolVersion: '2025-06-18' })
    told.kill(signal)
    assert.deepEqual([await told.closed, told.stderr], [0, ''], signal)
  }
  const cached = path.join(dir, 'cache')
  fs.cpSync(plugin, cached, { recursive: true })
  const lost = spawnSync(path.join(cached, 'bin/egdesk-dev-wiki'), ['desk'], { cwd: root, env, input: '', encoding: 'utf8' })
  assert.deepEqual([lost.status, lost.stdout], [1, ''])
  assert.match(lost.stderr, /저장소 안의 플러그인/)
})

test('codex-config follows a verified link, but a copied worktree keeps its own command', () => {
  const { env, dir, plugin, addWorktree } = installed()
  const tree = addWorktree('연결된 폴더'), copy = path.join(dir, '복사한 폴더')
  fs.cpSync(tree, copy, { recursive: true })
  const wrapper = base => path.join(base, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')
  const command = cwd => {
    const out = execFileSync(wrapper(cwd), ['codex-config'], { cwd, env, encoding: 'utf8' })
    return JSON.parse(out.slice(out.indexOf('\n{') + 1)).hooks.SessionStart[0].hooks[0].command
  }
  const prefix = '/usr/bin/env EGDESK_DEV_WIKI_CODEX_CONTEXT=expanded '
  assert.equal(command(tree), prefix + '"' + path.join(plugin, 'bin/egdesk-dev-wiki') + '" hook SessionStart')
  assert.equal(command(copy), prefix + '"' + wrapper(copy) + '" hook SessionStart')
})

test('codex-config는 본 저장소의 설정 위치와 승인 절차를 안내하고 절대 경로 명령은 직접 호출할 수 있다', () => {
  const { env, root, plugin } = installed()
  const text = execFileSync(path.join(plugin, 'bin/egdesk-dev-wiki'), ['codex-config'], { cwd: root, env, encoding: 'utf8' })
  assert.match(text, /본 저장소.*\.codex\/hooks\.json/)
  assert.match(text, /\/hooks.*목록.*신뢰/)
  assert.match(text, /\[mcp_servers\.egdesk_dev_wiki\]/)
  assert.equal(text.includes('CLAUDE_PLUGIN_ROOT'), false)
  const { hooks } = JSON.parse(text.slice(text.indexOf('\n{') + 1))
  const done = spawnSync('/bin/sh', ['-c', hooks.SessionStart[0].hooks[0].command], { cwd: root, env, input: JSON.stringify({ session_id: 'c', cwd: root, source: 'startup' }), encoding: 'utf8' })
  assert.ok(done.stdout.includes('활성 구현 경로'))
})

test('doctor는 건강하면 0, 정본이 깨졌으면 1로 끝나고 홈 경로를 보이지 않는다', () => {
  const { env, root, plugin } = installed()
  const wrapper = path.join(plugin, 'bin/egdesk-dev-wiki')
  const run = (...args) => spawnSync(wrapper, args, { cwd: root, env, encoding: 'utf8' })
  const good = run('doctor')
  assert.equal(good.status, 0, good.stderr)
  for (const word of ['Node', 'SQLite', `${loadCatalog().pages.length}쪽`, '정본 ok', '보조 ok', '바뀐 원문 0', '대기 정정 0']) assert.ok(good.stdout.includes(word), word)
  const inHome = spawnSync(wrapper, ['doctor'], { cwd: root, env: { ...env, EGDESK_DATA_DIR: path.join(env.HOME, '데이터') }, encoding: 'utf8' })
  assert.ok(inHome.stdout.includes('~/데이터/agent-wiki') && !inHome.stdout.includes(env.HOME))
  const doc = path.join(root, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  assert.match(run('doctor').stdout, /바뀐 원문 1[\s\S]*concept\/ontology/)
  assert.match(run('index', '--stamp').stdout, /지문 1곳/)
  assert.match(run('doctor').stdout, /바뀐 원문 0/)
  const file = path.join(env.EGDESK_DATA_DIR, 'agent-wiki/egdesk-dev-wiki.sqlite')
  for (const suffix of ['-wal', '-shm']) fs.rmSync(file + suffix, { force: true })
  fs.writeFileSync(file, '깨짐'.repeat(2000))
  const bad = run('doctor')
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /지우거나 초기화하지 않았어요/)
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('깨짐'))
  assert.equal(run('resolve', 'fix/없음').status, 1)
})
