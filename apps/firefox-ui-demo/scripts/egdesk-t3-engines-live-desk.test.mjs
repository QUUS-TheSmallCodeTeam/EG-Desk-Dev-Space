// The model is local and deterministic. The installed CLIs, their native MCP
// transports, wiki lookup, bridge and Firefox window are real. No account, user
// profile, saved T3 configuration or consent is used by this test.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { REPO_ROOT } from '../../../plugins/egdesk-dev-wiki/tests/helpers.mjs'
import { registerFixtureFolder } from './egdesk-blind-desk-fixtures.mjs'
import { bootRealTwoProcessStack, privateDeskEnv, waitUntil } from './egdesk-real-firefox-bridge.support.mjs'
import { fakeModel, fakeResponsesModel } from './egdesk-tryout-fresh.mjs'

const request = '카드와 원본 참조의 관계를 기억 지도에서 보여 주세요. 폴더에서 견적 파일을 펼쳐 본 뒤 지금 놓은 것만 다 거둬 주세요.'
const fileName = '견적.txt'
const quote = '견본 상자 두 개'
const find = name => (process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute)
  .map(dir => path.join(dir, name)).find(file => {
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
  })

// Unwrap only the latest tool response, not the prompt or a previous success.
function unpack(value, depth = 0) {
  if (depth > 8 || value == null) return null
  if (typeof value === 'string') {
    // Antigravity appends a file URI after the JSON for binary MCP results.
    const json = value.split('\n[Resource offloaded to file://', 1)[0]
    try { return unpack(JSON.parse(json), depth + 1) } catch { return null }
  }
  if (typeof value !== 'object') return null
  if ('ok' in value || 'deskLink' in value) return value
  for (const part of Object.values(value)) {
    const found = unpack(part, depth + 1)
    if (found) return found
  }
  return null
}

function lastResult(body) {
  if (body.input) return body.input.findLast?.(item => item.type === 'function_call_output')?.output
  if (body.contents) return body.contents.at(-1)?.parts?.find(part => part.functionResponse)?.functionResponse?.response
  // Claude can append a system reminder after the latest user tool result.
  const message = body.messages?.findLast?.(item => item.role !== 'system')
  return message?.content?.find?.(part => part.type === 'tool_result')?.content
}

// A tool success and a local file name alone do not show that a model saw
// anything. Require image input in the turn that follows this capture.
function projectJpeg(result, tmp) {
  assert.equal(result.coverage, 'unmasked')
  assert.equal(result.maskedPixels, 0)
  const file = fs.realpathSync.native(result.imagePath)
  assert.equal(path.dirname(path.dirname(file)), fs.realpathSync.native(tmp))
  assert.match(path.basename(path.dirname(file)), /^egdesk-look-/)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const bytes = fs.readFileSync(file)
  assert.ok(bytes.length > 200 && bytes.length <= 2_000_000 && bytes.readUInt16BE(0) === 0xffd8)
  return bytes.toString('base64')
}

function receivedJpeg(body, encoded) {
  const images = []
  function collect(item) {
    if (!item || typeof item !== 'object') return
    if (item.type === 'input_image') images.push(item.image_url?.replace(/^data:image\/jpeg;base64,/, ''))
    if (item.type === 'image' && item.source?.media_type === 'image/jpeg') images.push(item.source.data)
    if (item.inlineData?.mimeType === 'image/jpeg') images.push(item.inlineData.data)
    for (const part of Object.values(item)) collect(part)
  }
  if (body.input) collect(body.input.slice(body.input.findLastIndex(item => item.type === 'function_call_output')))
  else if (body.contents) collect(body.contents.at(-1))
  else collect(lastResult(body))
  return images.includes(encoded)
}

async function* conversation({ firefox, folderId, look }) {
  const lookup = yield ['wiki_search', { query: '카드와 원본 참조' }]
  const { deskLink } = lookup
  assert.equal(deskLink?.relation, 'binds')
  const { context, sessionToken, actions } = yield ['egdesk', {}]
  assert.ok(sessionToken && context?.screenOpen && context?.ontologyMapReady)
  assert.equal(actions.some(entry => entry.action === 'desk_look'), look)
  const desk = (action, args = {}) => ['egdesk', { action, args, sessionToken }]
  const before = yield desk('desk_inspect')
  assert.equal(before.live, true)
  const folder = before.cards.find(card => card.id === folderId)
  assert.deepEqual(folder?.files, [fileName])
  const map = yield desk(deskLink.action, deskLink.args)
  assert.equal(map.ontologyInView, true)
  assert.deepEqual(map.ontology?.relations, [{ source: 'egdesk.card', target: 'source.ref', relation: 'binds' }])
  const mapId = map.ontology.cardId
  await waitUntil(() => firefox.callChrome(id => {
    const el = document.getElementById(id)
    return el?.getClientRects().length && el.textContent.includes('카드')
  }, mapId), { label: 'the ontology relationship is visible', timeoutMs: 5000 })
  if (look) yield desk('desk_look', { cardId: mapId })
  const first = yield desk('desk_arrange', { takeBack: ['all'] })
  assert.deepEqual(first.takenBack.map(card => card.id), [mapId])
  const files = yield desk('desk_arrange', { openCards: [{ kind: 'file', folder: folder.id, name: folder.files[0] }] })
  assert.equal(files.cards.length, 1)
  assert.equal(files.cards[0].inView, true)
  const fileId = files.cards[0].id
  await waitUntil(() => firefox.callChrome((id, text) => {
    const card = document.getElementById(id)
    const editor = card?.querySelector('.egdesk-file-editor')
    const line = card?.querySelector('.egdesk-file-code-editor .cm-line')
    return editor?.value === text && (editor.getClientRects().length > 0 ||
      (line?.getClientRects().length > 0 && line.textContent === text))
  }, fileId, quote), { label: 'the opened file shows the fixture content', timeoutMs: 5000 })
  if (look) yield desk('desk_look', { cardId: fileId })
  const last = yield desk('desk_arrange', { takeBack: ['all'] })
  assert.deepEqual(last.takenBack.map(card => card.id), [fileId])
  const after = yield desk('desk_inspect')
  assert.deepEqual(after.cards.map(card => [card.id, card.geometry]), before.cards.map(card => [card.id, card.geometry]))
  assert.deepEqual(after.camera, before.camera)
  assert.ok(await firefox.callChrome((folder, opened) => !!document.getElementById(folder) &&
    opened.every(id => !document.getElementById(id)), folderId, [mapId, fileId]))
}

// Only the two T3 tools and a local image read of their verified screenshot.
function createScript(desk) {
  const flow = conversation(desk)
  let failure, previous, pendingImage, done = false
  return {
    async reply(body) {
      if (failure || done) return
      try {
        const names = body.tools.flatMap(tool => tool.functionDeclarations ?? tool.function_declarations ?? tool).map(t => t.name).filter(Boolean)
        const data = pendingImage?.result ?? (previous ? unpack(lastResult(body)) : undefined)
        if (previous) assert.ok(data && data.ok !== false, previous + ' did not return its result to the model: ' + (data?.error?.code || data?.code || 'missing'))
        if (previous === 'desk_look') {
          const encoded = pendingImage?.encoded ?? projectJpeg(data, desk.tmp)
          if (!pendingImage && body.contents && !receivedJpeg(body, encoded)) {
            assert.ok(names.includes('read_file'))
            assert.match(data.screenCheck, /imagePath.*read_file.*Path/)
            pendingImage = { result: data, encoded }
            return ['read_file', { Path: data.imagePath }]
          }
          assert.ok(receivedJpeg(body, encoded), 'The current screenshot must reach the model as image input')
          pendingImage = null
        }
        const step = await flow.next(data)
        if (step.done) { done = true; return }
        const [tool, args] = step.value
        previous = args.action || tool
        if (names.includes('call_mcp_tool')) {
          const ServerName = tool === 'wiki_search' ? 'egdesk-dev-wiki' : 'egdesk'
          assert.ok(JSON.stringify(body.systemInstruction).includes(tool), tool + ' missing from the MCP catalog')
          return ['call_mcp_tool', { ServerName, ToolName: tool, Arguments: args }]
        }
        const namespace = body.tools.find(group => group.type === 'namespace' && group.name.startsWith('mcp__') && group.tools?.some(entry => entry.name === tool))
        const name = namespace ? tool : names.find(n => n === tool || n.endsWith('_' + tool))
        assert.ok(name, tool + ' not advertised, available MCP tools: ' + names.filter(n => /wiki|desk/i.test(n)).join(','))
        return [name, args, namespace?.name]
      } catch (error) { failure = error }
    },
    check() {
      if (failure) throw failure
      assert.equal(done, true, 'The CLI stopped after ' + (previous || 'startup'))
    },
  }
}

function invocation(engine, root, model, servers) {
  const put = (file, data) => {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    fs.writeFileSync(target, data, { mode: 0o600 })
    return target
  }
  if (engine === 'codex') {
    const enc = JSON.stringify
    put('config.toml', [
      'model = "trial"', 'model_provider = "trial"', 'sandbox_mode = "read-only"', 'approval_policy = "never"',
      'check_for_update_on_startup = false', 'tool_output_token_limit = 80000',
      '[analytics]', 'enabled = false', '[model_providers.trial]', 'name = "trial"', 'base_url = "' + model.url + '/v1"',
      'wire_api = "responses"', 'env_key = "TRIAL_API_KEY"',
      ...Object.entries(servers).flatMap(([name, server]) => [
        '[mcp_servers.' + name + ']', 'command = ' + enc(server.command), 'args = ' + enc(server.args),
        'required = true', 'default_tools_approval_mode = "approve"', '[mcp_servers.' + name + '.env]',
        ...Object.entries(server.env).map(([k, v]) => k + ' = ' + enc(v)),
      ]),
    ].join('\n'))
    return { args: ['exec', '--json', '--skip-git-repo-check', request], env: { CODEX_HOME: root }, key: 'Bearer ' + model.more.TRIAL_API_KEY }
  }
  if (engine === 'claude') {
    const config = put('mcp.json', JSON.stringify({ mcpServers: servers }))
    return { args: ['-p', request, '--model', 'claude-sonnet-5-6', '--strict-mcp-config', '--mcp-config', config,
      '--permission-mode', 'dontAsk', '--allowedTools', 'mcp__egdesk__egdesk,mcp__egdesk-dev-wiki__wiki_search',
      '--output-format', 'stream-json', '--verbose'], env: { ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1' },
    key: model.more.ANTHROPIC_API_KEY }
  }
  put('.agents/mcp_config.json', JSON.stringify({ mcpServers: servers }))
  const settings = { sharedServer: 'off', toolPermission: 'always-proceed', trustedWorkspaces: [root], modelProvider: 'gemini',
    customModelsConfig: { customModels: { trial: {
      modelName: 'gemini-api://' + model.more.GOOGLE_GEMINI_BASE_URL + '/models/trial', label: 'trial', toolFormatterType: 'TOOL_FORMATTER_TYPE_NONE',
    } } } }
  return { args: ['-p', request, '--model', 'trial', '--no-server', '--disable-slash-commands',
    '--log-file', path.join(root, 'trial.log'), '--settings', JSON.stringify(settings), '--output-format', 'stream-json'],
  env: { AGY_CLI_GRAPHICS: 'off', AGY_CLI_OSC94: 'off' }, key: model.more.GEMINI_API_KEY }
}

async function runEngine(t, engine, binary, desk) {
  const { dataDir, bridge, profileId, firefox } = desk
  const root = path.join(dataDir, 'work-' + engine)
  const home = path.join(dataDir, 'home-' + engine)
  const files = path.join(dataDir, 'quotes-' + engine)
  for (const dir of [root, home, files]) fs.mkdirSync(dir, { mode: 0o700 })
  fs.writeFileSync(path.join(files, fileName), quote, { mode: 0o600 })
  const { rootId, directoryId, name } = await registerFixtureFolder(bridge.baseUrl, files)
  const folderId = await firefox.callChrome(record => window.__egdesk.cardRuntime.openFileCard({
    openMode: 'new', restore: true, placement: { x: 80, y: 140, width: 330, height: 250 }, record,
  }).id, { version: 1, root: { rootId, directoryId, name } })
  await waitUntil(() => firefox.callChrome(id => document.getElementById(id)?.querySelectorAll('.egdesk-file-tree [data-kind="file"]').length === 1, folderId),
    { label: 'the sample folder is visible' })
  const env = { ...privateDeskEnv(home), EGDESK_DATA_DIR: dataDir, EGDESK_BRIDGE_URL: bridge.baseUrl,
    EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dataDir, 'ontology/profiles'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profileId,
    EGDESK_DEV_WIKI_ROOT: REPO_ROOT, EGDESK_DEV_WIKI_DECISION: 'off', EGDESK_DEV_WIKI_AUTO_RECORD: 'off',
    EGDESK_DEV_WIKI_TEAM_MODE: 'off', CODE_MAP_DB: path.join(root, 'test-map.sqlite') }
  const config = desk.project ? await desk.project.config() : JSON.parse(execFileSync(process.execPath, [path.join(REPO_ROOT, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki.mjs'),
    't3-mcp-config', '--this-checkout', '--with-ontology', '--with-desk'], { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 10000 }))
  if (desk.project) env.HOME = desk.project.home
  const servers = Object.fromEntries(config.map(({ name, server }) => [name, { command: server.command, args: server.args, env: { ...env, ...server.env } }]))
  assert.deepEqual(Object.keys(servers).sort(), ['egdesk', 'egdesk-dev-wiki'])
  assert.equal(servers.egdesk.env.EGDESK_PROJECT_LOOK_PROFILE, undefined)
  assert.equal(servers.egdesk.env.EGDESK_PROJECT_DESK, desk.project ? profileId : undefined)
  const flow = createScript({ firefox, folderId, tmp: home, look: Boolean(desk.project) })
  const model = engine === 'codex' ? await fakeResponsesModel(flow.reply) : await fakeModel(flow.reply, { engine })
  try {
    const cli = invocation(engine, root, model, servers)
    const failure = await new Promise(resolve => {
      const proc = execFile(binary, cli.args, { cwd: root, env: { ...privateDeskEnv(home), ...cli.env, ...model.more },
        signal: t.signal, timeout: 90000, maxBuffer: 8 * 1024 * 1024 }, error => resolve(error?.code ?? null))
      proc.stdin.end()
    })
    assert.equal(failure, null, engine + ' CLI failed')
    assert.deepEqual([...model.keys], [cli.key], 'Only the isolated test identity reached the loopback model')
    flow.check()
  } finally { model.close() }
}

for (const projectLook of [false, true]) for (const [engine, name] of [['codex', 'codex'], ['claude', 'claude'], ['antigravity', 'agy']]) {
  const scenario = projectLook ? 'receives the map and file images from the project desk' : 'opens the wiki relationship and a file on the live desk'
  test(engine + ' ' + scenario + ', then takes back only its own cards', { timeout: 145000 }, async t => {
    const binary = find(name)
    if (!binary) return t.skip(name + ' CLI is unavailable')
    const desk = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true, entry: 'project', signal: t.signal, projectLook })
    try { await runEngine(t, engine, binary, desk) } finally { await desk.teardown() }
  })
}
