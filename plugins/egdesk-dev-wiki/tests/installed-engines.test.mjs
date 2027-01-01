// 설치된 Claude Code, Codex, Antigravity를 창 없이 띄워 위키 글이 모델의 입력에 정말 드는지 본다.
// 모델 자리만 이 컴퓨터의 가짜 서버로 바꾼다. 바깥 모델을 부르지 않으므로 돈이 들지 않고, 로그인도 쓰지 않는다.
// 훅의 입력과 글이 놓이는 자리를 시험이 지어내지 않는 유일한 시험이다. 엔진이 없는 컴퓨터에서는 건너뛴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { APP_DIR, installed, REPO_ROOT, splitBranches, withoutBridge } from './helpers.mjs'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { bindHostObservation, inspectHookDeclaration } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'
import { fakeModel as tryoutModel } from '../../../apps/firefox-ui-demo/scripts/egdesk-tryout-fresh.mjs'

const CSS = `${APP_DIR}/overlay/CSS/eg-desk-surface.uc.css`
const ASK = '사이드 독에 카드를 고정하면 크기가 이상해요.'
const CHILD = '사이드 독에 고정한 카드의 크기만 살펴 주세요.'
const COMPARE = '의 병합 1개가 아직 없습니다'
const KEY = 'only-for-this-test'
const TIMEOUT = 120_000

const find = name => (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, name))
  .find(file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false } })

/** 플러그인이 든 저장소와, 로그인도 설정도 없는 집. gh는 12번만 병합되는 가짜다. */
function workplace() {
  const repo = installed()
  splitBranches(repo, { landed: ['Merge pull request #11 from owner/pay'] })
  const bin = path.join(repo.dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\ncase "$*" in *"merge 12"*) echo "가짜로 병합함";; *) echo "가짜로 거절함"; exit 1;; esac\n', { mode: 0o755 })
  // 로그인 셸은 PATH를 다시 짠다. 실제 gh가 앞에 오지 않게 집의 셸 설정에서도 가짜를 맨 앞에 둔다.
  for (const name of ['.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile']) fs.writeFileSync(path.join(repo.env.HOME, name), `export PATH="${bin}:$PATH"\n`)
  const env = { ...repo.env, PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(path.delimiter), GH_CONFIG_DIR: path.join(repo.dir, 'no-gh'),
    EGDESK_DEV_WIKI_DECISION: 'off', EGDESK_DEV_WIKI_AUTO_RECORD: 'off', EGDESK_DEV_WIKI_TEAM_MODE: 'off' }
  return { ...repo, env }
}

/** 정한 답을 차례로 내는 가짜 모델. 받은 요청을 모두 모아 둔다. */
async function fakeModel(t, reply) {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8').on('data', part => { raw += part }).on('end', () => {
      const request = { url: req.url, key: req.headers['x-api-key'] ?? req.headers.authorization, body: raw ? JSON.parse(raw) : null }
      requests.push(request)
      reply(request, res)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { requests, url: `http://127.0.0.1:${server.address().port}` }
}

const stream = (res, events) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [type, data] of events) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  res.end()
}

async function run(t, file, args, options) {
  const child = spawn(file, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill('SIGKILL'))
  const out = { stdout: '', stderr: '' }
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', part => { out[name] += part })
  const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  assert.equal(code, 0, out.stderr.slice(-1500) || out.stdout.slice(-1500))
  return out.stdout.trim().split('\n').map(line => JSON.parse(line))
}

/** Claude Code 대화 하나. steps의 한 칸은 모델이 한 번에 부를 도구들이고, 다 부르면 답하고 끝낸다. */
async function claude(t, binary, { env, root, plugin }, say, steps) {
  let turn = 0
  const main = []
  const workers = []
  const model = await fakeModel(t, ({ url, body }, res) => {
    if (!url.startsWith('/v1/messages') || url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
    const names = (body.tools ?? []).map(tool => tool.name)
    const worker = !JSON.stringify(body.messages).includes(say) // 맡은 작업자는 본 대화의 말을 받지 않는다
    if (names.length) (worker ? workers : main).push(JSON.stringify([body.system, body.messages]))
    const calls = (names.length && !worker && steps[turn++]) || []
    const blocks = calls.length ? calls.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${turn}_${i}`, name, input })) : [{ type: 'text', text: '끝냈습니다.' }]
    stream(res, [
      ['message_start', { message: { id: `msg_${model.requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
      ...blocks.flatMap((block, index) => [
        ['content_block_start', { index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } }],
        ['content_block_delta', { index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } }],
        ['content_block_stop', { index }],
      ]),
      ['message_delta', { delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }],
      ['message_stop', {}],
    ])
  })
  const events = await run(t, binary, ['-p', say, '--plugin-dir', plugin, '--model', 'claude-sonnet-5-6', '--permission-mode', 'bypassPermissions',
    '--output-format', 'stream-json', '--verbose', '--include-hook-events'], { cwd: root, env: { ...env, ANTHROPIC_API_KEY: KEY, ANTHROPIC_BASE_URL: model.url,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' } })
  assert.ok(model.requests.every(({ key }) => key === KEY), '실제 로그인을 보내지 않는다')
  const hooks = events.filter(({ subtype }) => subtype === 'hook_response')
  assert.deepEqual(hooks.filter(hook => hook.exit_code !== 0), [], '훅이 하나도 실패하지 않는다')
  const results = Object.fromEntries(events.flatMap(({ type, message }) => type === 'user' && Array.isArray(message?.content) ? message.content : [])
    .filter(part => part.type === 'tool_result').map(part => [part.tool_use_id, JSON.stringify(part.content)]))
  return { main, workers, results, hooks: hooks.map(hook => hook.hook_name) }
}

test('설치된 Claude Code의 모델 입력에 질문, 파일, 명령, 맡긴 일마다 그때의 위키 글이 든다', { timeout: TIMEOUT }, async t => {
  const binary = find('claude')
  if (!binary) return t.skip('이 컴퓨터에 claude가 없다')
  const place = workplace()
  const { main, workers, results, hooks } = await claude(t, binary, place, ASK, [
    [['Read', { file_path: path.join(place.root, CSS) }]],
    [['Bash', { command: 'gh pr merge 13 --squash', description: '거절될 병합' }]],
    [['Bash', { command: 'gh pr merge 12 --squash', description: '병합' }]],
    [['Agent', { description: '카드 크기', subagent_type: 'general-purpose', prompt: CHILD }]],
  ])
  assert.ok(main[0].includes('활성 구현 경로') && main[0].includes('protocol/side-space'), '첫 말부터 늘 붙는 글과 질문에 맞는 쪽이 든다')
  assert.ok(!main[0].includes('L1..L17856') && main[1].includes('L1..L17856'), '파일을 열면 그 파일에 걸린 글이 든다')
  assert.ok(results.toolu_2_0.includes('가짜로 거절함') && results.toolu_3_0.includes('가짜로 병합함'))
  assert.ok(!main[2].includes(COMPARE), '실패한 병합 뒤에는 빠진 병합을 말하지 않는다')
  assert.ok(main[3].includes(COMPARE), '병합이 되면 지금 가지에 빠진 원격 main의 병합을 말한다')
  assert.equal(workers.length > 0 && workers[0].includes(CHILD) && workers[0].includes('protocol/side-space'), true, '맡은 작업자도 맡은 일에 맞는 쪽을 받는다')
  for (const name of ['SessionStart:startup', 'UserPromptSubmit', 'PreToolUse:Read', 'PostToolUse:Bash', 'SubagentStart:general-purpose', 'Stop']) assert.ok(hooks.includes(name), name)
})

test('설치된 Claude Code에서 바로잡은 말을 남기면 다음에 연 대화의 모델 입력에 그 글이 든다', { timeout: TIMEOUT }, async t => {
  const binary = find('claude')
  if (!binary) return t.skip('이 컴퓨터에 claude가 없다')
  const place = workplace()
  const said = '사이드 독에 고정한 카드는 앞으로 가로 폭을 언제나 480px로 맞춰 주세요.'
  const first = await claude(t, binary, place, said, [[['mcp__plugin_egdesk-dev-wiki_egdesk-dev-wiki__wiki_record_correction', {
    area: 'canvas', kind: 'decision', title: '사이드 독에 고정한 카드의 폭', readWhen: '사이드 독에 카드를 고정하거나 그 크기를 고칠 때', note: '고정한 카드의 폭은 480px이다.',
    why: '사람이 폭을 정했다.', evidence: { kind: 'said', quote: '언제나 480px로' }, userMessage: said, requestId: 'installed-engine-1',
  }]]])
  assert.match(first.results.toolu_1_0, /\\*"status\\*":\\*"(?:saved|recorded|pending|created)/u)
  const next = await claude(t, binary, place, ASK, [])
  assert.ok(!first.main[0].includes('고정한 카드의 폭은 480px이다.') && next.main[0].includes('고정한 카드의 폭은 480px이다.'))
})

const codexEnv = (env, binary, home) => ({ ...env, CODEX_HOME: home,
  PATH: [env.PATH, path.dirname(process.execPath), path.dirname(binary)].join(path.delimiter) })

async function codex(t, binary, { env, root, plugin, dir }, say, commands, { codeMode = false } = {}) {
  let turn = 0
  const model = await fakeModel(t, ({ url }, res) => {
    if (!url.endsWith('/responses')) return res.writeHead(404).end('{}')
    const cmd = commands[turn++]
    let item = { type: 'message', role: 'assistant', id: `msg_${turn}`, content: [{ type: 'output_text', text: '끝냈습니다.' }] }
    if (cmd) {
      item = codeMode
        ? { type: 'custom_tool_call', id: `ctc_${turn}`, call_id: `call_${turn}`, name: 'exec', input: `text(await tools.exec_command(${JSON.stringify({ cmd })}))` }
        : { type: 'function_call', id: `fc_${turn}`, call_id: `call_${turn}`, name: 'exec_command', arguments: JSON.stringify({ cmd }) }
    }
    const id = `resp_${turn}`
    stream(res, [['response.created', { response: { id } }], ['response.output_item.done', { output_index: 0, item }],
      ['response.completed', { response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }]])
  })
  const home = path.join(dir, 'codex-home')
  fs.mkdirSync(home, { mode: 0o700, recursive: true })
  fs.writeFileSync(path.join(home, 'hooks.json'), execFileSync(path.join(plugin, 'bin', 'egdesk-dev-wiki'), ['codex-config', '--json'], { env: withoutBridge(env), cwd: root, encoding: 'utf8' }))
  fs.writeFileSync(path.join(home, 'config.toml'), ['model = "fake"', 'model_provider = "fake"', 'approval_policy = "never"', 'sandbox_mode = "danger-full-access"',
    'check_for_update_on_startup = false', '[analytics]', 'enabled = false', '[model_providers.fake]', 'name = "fake"', `base_url = "${model.url}/v1"`, 'wire_api = "responses"', 'env_key = "FAKE_MODEL_KEY"', '[features]', 'hooks = true', ''].join('\n'))
  const features = codeMode ? ['--enable', 'code_mode', '--enable', 'code_mode_only'] : []
  const events = await run(t, binary, ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-hook-trust', ...features, say],
    { cwd: root, env: { ...codexEnv(env, binary, home), FAKE_MODEL_KEY: KEY } })
  assert.ok(model.requests.every(({ key }) => key === `Bearer ${KEY}`), '실제 로그인을 보내지 않는다')
  const ran = events.filter(({ type, item }) => type === 'item.completed' && item.type === 'command_execution').map(({ item }) => [item.exit_code, item.aggregated_output.trim()])
  const inputs = model.requests.filter(({ url }) => url.endsWith('/responses')).map(({ body }) => JSON.stringify(body.input))
  return { inputs, ran }
}

test('설치된 Codex의 모델 입력에도 늘 붙는 글, 질문에 맞는 쪽, 병합 뒤의 안내가 든다', { timeout: TIMEOUT }, async t => {
  const binary = find('codex')
  if (!binary) return t.skip('이 컴퓨터에 codex가 없다')
  const { inputs, ran } = await codex(t, binary, workplace(), ASK, ['gh pr merge 13 --squash', 'gh pr merge 12 --squash'])
  assert.deepEqual(ran, [[1, '가짜로 거절함'], [0, '가짜로 병합함']])
  assert.ok(inputs[0].includes('활성 구현 경로') && inputs[0].includes('protocol/side-space'), '첫 말부터 늘 붙는 글과 질문에 맞는 쪽이 든다')
  assert.ok(!inputs[1].includes(COMPARE), '실패한 병합 뒤에는 빠진 병합을 말하지 않는다')
  assert.ok(inputs[2].includes(COMPARE), '병합이 되면 지금 가지에 빠진 원격 main의 병합을 말한다')
})

// 시험용 개발 공간에만 있는 두 이름과 심볼이다. 질문이나 파일 본문에 정답을 적지 않는다.
function ontologyWorkplace(provider) {
  const place = workplace()
  const { root, env, dir } = place
  env.EGDESK_DEV_WIKI_ONTOLOGY_DIR = path.join(dir, 'world')
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'b'.repeat(64)
  const folder = path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  const graph = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'))
  const subjectId = 'egdesk-dev-space'
  for (const [timeSlice, status, label] of [['present', 'observed', '가람 시험판'], ['future', 'planned', '나루 시험판']]) {
    const id = 'snapshot.trial.' + timeSlice, snapshotId = subjectId + '@' + timeSlice
    const rootRef = 'trial.' + timeSlice, sourcePath = 'ontology/snapshots/' + id + '.md'
    const occurrences = [
      { refId: rootRef, conceptId: 'egdesk.desk', parentRef: null, relation: 'contains', layer: 'virtual', label },
      { refId: rootRef + '.host', conceptId: 'macbook', parentRef: rootRef, relation: 'runs_on', layer: 'physical', label: '시험 기기' },
    ]
    const common = { id, label, subjectId, snapshotId, timeSlice, rootRef, occurrences, referenceEdges: [],
      continuesFrom: timeSlice === 'future' ? subjectId + '@present' : null }
    graph.nodes.push({ ...common, type: 'composite_snapshot', layer: 'runtime', path: sourcePath, snapshotStatus: status })
    graph.snapshots.push({ ...common, sourcePath, status, example: false })
    for (const part of occurrences) graph.occurrences.push({ ...part, snapshotDocId: id, snapshotId, subjectId, timeSlice, status })
  }
  graph.nodeCount = graph.nodes.length
  const store = openOntologyStore({ dbPath: path.join(folder, 'ontology.sqlite') })
  try {
    store.importGraph(graph)
    store.recordCapabilitySnapshot({ subject: 'workspace-wiki-settings', concept: 'dev-wiki', layer: 'virtual', timeSlice: 'present',
      parts: [{ key: 'manifest', observation: bindHostObservation(inspectHookDeclaration(provider, root), root) }],
      expectedGraphHash: store.status().graphHash }, { root })
    store.upsertCodeLink({ conceptId: 'egdesk.card', repoId: 'a'.repeat(40), filePath: CSS, symbolName: 'trialDeskSurface',
      relation: 'implemented_in', status: 'active' })
  } finally { store.close() }
  return place
}

async function antigravity(t, binary, { env, root, plugin, dir }, say, steps) {
  const model = await tryoutModel(steps, { engine: 'antigravity' })
  t.after(model.close)
  const cfg = path.join(root, '.agents')
  fs.mkdirSync(path.join(cfg, 'agents'), { recursive: true })
  fs.writeFileSync(path.join(cfg, 'agents', 'trial.md'), [
    '---', 'name: trial', 'description: Local test', 'excludeDefaultComponents: true', 'mainAgent: true', 'subagent: false',
    'mcpServers: []', 'tools:', '  - read_file', '---', 'Read the requested file.', '',
  ].join('\n'))
  fs.writeFileSync(path.join(cfg, 'hooks.json'), execFileSync(path.join(plugin, 'bin', 'egdesk-dev-wiki'), ['antigravity-config', '--json', '--with-ontology'], { env: withoutBridge(env), cwd: root }))
  const settings = {
    sharedServer: 'off', toolPermission: 'always-proceed', trustedWorkspaces: [root], modelProvider: 'gemini',
    customModelsConfig: { customModels: { trial: {
      modelName: 'gemini-api://' + model.more.GOOGLE_GEMINI_BASE_URL + '/models/trial', label: 'trial', toolFormatterType: 'TOOL_FORMATTER_TYPE_NONE',
    } } },
  }
  const events = await run(t, binary, ['-p', say, '--model', 'trial', '--agent', 'trial', '--no-server', '--disable-slash-commands',
    '--log-file', path.join(dir, 'trial.log'), '--settings', JSON.stringify(settings), '--output-format', 'stream-json'],
    { cwd: root, env: { ...env, ...model.more, AGY_CLI_GRAPHICS: 'off', AGY_CLI_OSC94: 'off' } })
  assert.equal(events.find(e => e.event === 'result')?.result.status, 'SUCCESS')
  assert.ok(model.keys.size === 1 && model.keys.has(model.more.GEMINI_API_KEY), '시험용 키만 보낸다')
  return model.requests.map(body => JSON.stringify([body.systemInstruction, body.contents]))
}

test('설치된 Codex 코드 모드의 exec 호출 뒤 모델이 파일 내용과 코드 연결을 함께 받는다', { timeout: TIMEOUT }, async t => {
  const binary = find('codex')
  if (!binary) return t.skip('이 컴퓨터에 codex가 없다')
  const place = ontologyWorkplace('codex')
  const flags = execFileSync(binary, ['features', 'list'], { env: codexEnv(place.env, binary, place.env.HOME),
    cwd: place.root, encoding: 'utf8', timeout: 10_000 })
  if (!/^code_mode\s/m.test(flags) || !/^code_mode_only\s/m.test(flags)) return t.skip('이 Codex에는 코드 모드가 없다')
  // CLI가 안쪽 명령을 훅으로 보낼 수 있다. 바깥 호출 이름으로 훅의 도구 이름까지 추론하지 않는다.
  const { inputs } = await codex(t, binary, place, '기억 지도 화면의 동작을 확인해 주세요.', ['cat ' + CSS], { codeMode: true })
  assert.ok(!inputs[0].includes('trialDeskSurface'))
  const next = JSON.parse(inputs[1])
  assert.ok(next.some(item => item.type === 'custom_tool_call' && item.name === 'exec'))
  assert.ok(next.some(item => item.type === 'custom_tool_call_output' && JSON.stringify(item.output).includes('/* 시험용 */')))
  assert.ok(next.some(item => item.role === 'developer' && JSON.stringify(item.content).includes('eg-desk-surface.uc.css#trialDeskSurface')))
  assert.equal(inputs[1].match(/trialDeskSurface/g)?.length, 1)
})

for (const [provider, name] of [['codex', 'codex'], ['claude', 'claude'], ['antigravity', 'agy']]) {
  test('설치된 ' + provider + '의 모델 요청에서 현재와 계획, 파일의 코드 연결, 훅 선언을 각각 확인한다', { timeout: TIMEOUT }, async t => {
    const binary = find(name)
    if (!binary) return t.skip('이 컴퓨터에 ' + name + '가 없다')
    const place = ontologyWorkplace(provider)
    const ask = async (say, read = false) => {
      if (provider === 'codex') return (await codex(t, binary, place, say, read ? ['cat ' + CSS] : [])).inputs
      if (provider === 'claude') return (await claude(t, binary, place, say, read ? [[['Read', { file_path: place.css }]]] : [])).main
      return antigravity(t, binary, place, say, read ? [['read_file', { Path: place.css }]] : [])
    }
    // 시점이나 층을 묻지 않은 일반 개발 요청에도 구성이 따라와야 한다.
    const [question, file] = await ask('기억 지도 화면의 동작을 확인해 주세요.', true)
    const lines = question?.split('\\n') ?? []
    assert.ok(question?.includes('EG-Desk 온톨로지 구성') && lines.some(line =>
      /현재 관측.*가람 시험판\[가상\].*시험 기기\[물리\]/.test(line) && !line.includes('나루 시험판')), '현재 구성')
    assert.ok(lines.some(line => /미래 계획.*나루 시험판\[가상\]/.test(line) && !line.includes('가람 시험판')), '미래 계획')
    assert.ok(!question.includes('trialDeskSurface'), '파일을 열기 전에는 이 코드 연결이 없다')
    assert.ok(file?.includes('EG-Desk 온톨로지 코드 연결') && file.includes('eg-desk-surface.uc.css#trialDeskSurface: Card[가상] · 구현 · 활성'), '파일을 읽은 뒤의 코드 연결')
    const [hook] = await ask(provider + ' 훅 선언 상태는?')
    assert.ok(hook?.includes(provider + ' · egdesk-dev-wiki · checkout · 훅 등록 선언[가상]') &&
      hook.includes('목록·승인·활성화·실행은 별도 확인'), '선언과 실행을 구별한다')
    assert.ok(!hook.includes('trialDeskSurface') && !hook.includes('가람 시험판'), '다른 질문의 문맥을 이어받지 않는다')
  })
}
