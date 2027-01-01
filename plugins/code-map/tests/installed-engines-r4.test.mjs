// A standalone plugin installation has neither the checkout's target/ nor a
// Python fallback here. Both hooks and MCP have to reach the real Rust build.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { fakeModel, fakeResponsesModel } from '../../../apps/firefox-ui-demo/scripts/egdesk-tryout-fresh.mjs'

const source = fileURLToPath(new URL('../', import.meta.url))
const executable = file => {
  if (!file || !path.isAbsolute(file)) return false
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
}
const find = name => (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
  .map(dir => path.join(dir, name)).find(executable)
const rust = [process.env.CODE_MAP_BIN, path.resolve(source, '../../apps/firefox-ui-demo/helper-rust/code-map/target/release/code-map'),
  find('egdesk-code-map')].find(executable)

function fixture(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-map-cli-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, 'work'), home = path.join(dir, 'home'), plugin = path.join(dir, 'plugin'), bin = path.join(dir, 'bin')
  for (const folder of [home, root, bin, plugin]) fs.mkdirSync(folder, { mode: 0o700 })
  for (const item of ['.claude-plugin/plugin.json', '.mcp.json', 'hooks/hooks.json', 'bin/code-map']) {
    const dest = path.join(plugin, item)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(path.join(source, item), dest, fs.constants.COPYFILE_EXCL)
  }
  fs.symlinkSync(rust, path.join(bin, 'egdesk-code-map'))
  const env = {
    HOME: home, TMPDIR: dir, CODE_MAP_DB: path.join(dir, 'map.sqlite'), LANG: 'en_US.UTF-8',
    PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  }
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, env, encoding: 'utf8', timeout: 10000 })
  const wrapper = path.join(plugin, 'bin/code-map')
  run('git', 'init', '-q')
  fs.writeFileSync(path.join(root, 'estimate.js'), 'export function checkQuoteUnits() { return 6 }\n')
  run('git', 'add', 'estimate.js')
  run(wrapper, 'scan')
  run(wrapper, 'note', 'estimate.js', '주문수량 확인은 검사표로 진행합니다.')
  assert.equal(JSON.parse(run(wrapper, '--json', 'status')).symbol_extractor, 'tree-sitter-1')
  return { env, root, home, plugin, wrapper, run }
}

const request = '주문수량'
function configureCodex({ env, home, wrapper, run }, model) {
  const codex = path.join(home, '.codex')
  fs.mkdirSync(codex)
  const config = run(wrapper, 'codex-config')
  const start = config.indexOf('\n{')
  assert.ok(start > 0)
  const hooks = JSON.parse(config.slice(start))
  assert.ok(hooks.hooks.UserPromptSubmit)
  fs.writeFileSync(path.join(codex, 'hooks.json'), JSON.stringify(hooks))
  fs.writeFileSync(path.join(codex, 'config.toml'), [
    'model = "trial"', 'model_provider = "trial"', 'sandbox_mode = "read-only"', 'approval_policy = "never"',
    'check_for_update_on_startup = false', '[analytics]', 'enabled = false',
    '[model_providers.trial]', 'name = "trial"', 'base_url = "' + model.url + '/v1"',
    'wire_api = "responses"', 'env_key = "TRIAL_API_KEY"', config.slice(0, start),
    'required = true', 'default_tools_approval_mode = "approve"', '[mcp_servers.code_map.env]',
    ...Object.entries(env).map(([k, v]) => k + ' = ' + JSON.stringify(v)),
  ].join('\n'))
  // Only this fresh HOME and this fixture's generated hooks. Never change
  // the user's hook trust settings or inherit their provider credentials.
  return { args: ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-hook-trust', request],
    flags: { CODEX_HOME: codex }, key: 'Bearer ' + model.more.TRIAL_API_KEY }
}

for (const engine of ['codex', 'claude']) {
  test(engine + ' receives the Rust note on the first turn and the symbol through the installed MCP wrapper', { timeout: 90000 }, async t => {
    const cli = find(engine)
    if (!cli || !rust || process.platform === 'win32') return t.skip('Requires a POSIX CLI and the compiled Rust code-map')
    const setup = fixture(t)
    const turns = [], names = new Set()
    const reply = body => {
      if (!body.tools?.length) return
      const tools = body.tools.flatMap(tool => tool.type === 'namespace'
        ? tool.tools.map(sub => ({ name: sub.name, namespace: tool.name })) : tool)
      const tool = tools.find(item => /(?:^|_)map_node$/.test(item.name || ''))
      for (const item of tools) if (item.name?.includes('map_')) names.add(item.name)
      turns.push(JSON.stringify(body.input ?? [body.system, body.messages]))
      if (turns.length === 1 && tool) return [tool.name, { cwd: setup.root, path: 'estimate.js' }, tool.namespace]
    }
    const model = engine === 'codex' ? await fakeResponsesModel(reply) : await fakeModel(reply, { engine })
    try {
      const { args, flags, key } = engine === 'codex' ? configureCodex(setup, model) : {
        args: ['-p', request, '--plugin-dir', setup.plugin, '--model', 'claude-sonnet-5-6',
          '--permission-mode', 'dontAsk', '--allowedTools', 'mcp__plugin_code-map_code-map__map_node',
          '--output-format', 'stream-json', '--verbose', '--include-hook-events'],
        flags: { ENABLE_TOOL_SEARCH: 'false', DISABLE_AUTOUPDATER: '1' }, key: model.more.ANTHROPIC_API_KEY,
      }
      const work = promisify(execFile)(cli, args, { cwd: setup.root, env: { ...setup.env, ...flags, ...model.more },
        signal: t.signal, timeout: 70000, maxBuffer: 4 * 1024 * 1024 })
      work.child.stdin.end()
      await work
      assert.deepEqual([...model.keys], [key])
      assert.ok(turns[0]?.includes('code-map notes that match this request:'), 'missing UserPromptSubmit hook')
      assert.ok(turns[0]?.includes('주문수량 확인은 검사표로 진행합니다.'), 'missing prompt hook note')
      assert.ok(!turns[0].includes('checkQuoteUnits'), 'the prompt alone must not supply the symbol')
      assert.ok(turns[1]?.includes('checkQuoteUnits'), 'missing MCP symbol, advertised tools: ' + [...names].join(', '))
    } finally { model.close() }
  })
}
